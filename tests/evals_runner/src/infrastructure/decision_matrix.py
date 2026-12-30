"""Collect, validate and persist decision matrix measurements."""

from collections import defaultdict
from pathlib import Path
import subprocess
import tempfile

from domain.benchmark import nonempty
from domain.decision_publication import EFFORTS, TIERS, validate_setting
from domain.measurements import REVISION
from domain.model_settings import require_distinct_efforts
from domain.parsing import parse_answer
from domain.price_card import price_card
from domain.pricing import STANDARD_PRICES
from domain.matrix_results import summarize
import domain.matrix_checkpoint as matrix_rules
from infrastructure.artifacts import SUITE, file_digest
from infrastructure.decision_collection import regrade
from infrastructure.decision_inputs import catalog, measured_revision
from infrastructure.decision_publication import observations
import infrastructure.matrix_checkpoint as checkpoint
from infrastructure.matrix_run import measure, trace_cost
from infrastructure.model_settings import configured_grid

MODES = {"quick": (TIERS[:2], ("low",)), "screening": (TIERS, ("low",)), "full": (TIERS, EFFORTS)}


def plan(args, root):
    if args.collect or args.resume:
        saved = checkpoint.load_matrix(root)
        if saved["provider"] != "openai":
            raise ValueError("Unsupported decision matrix protocol")
        if saved.get("mode") not in (*MODES, "custom"):
            raise ValueError("Invalid recorded matrix mode")
        models, efforts = saved["models"], saved["efforts"]
        if (not isinstance(models, dict) or not models or not set(models) <= set(TIERS)
                or not all(map(nonempty, models.values())) or not isinstance(efforts, list)
                or not efforts or len(efforts) != len(set(efforts)) or not set(efforts) <= set(EFFORTS)):
            raise ValueError("Invalid recorded tiers or efforts")
        mapped = saved.get("effort_map")
        if (not isinstance(mapped, dict) or set(mapped) != set(efforts)
                or not all(map(nonempty, mapped.values()))):
            raise ValueError("Invalid recorded client efforts")
        require_distinct_efforts(mapped)
        if (args.collect and (not args.publish or "batch_sha256" in saved)
                and len(saved.get("batch_sha256", [])) != len(models) * len(efforts)):
            raise ValueError("Incomplete decision matrix")
    else:
        tiers, efforts = MODES[args.mode] if args.mode else (args.tier or TIERS, args.effort or EFFORTS)
        models, mapped = configured_grid(tiers, efforts)
        saved = {"version": checkpoint.MATRIX_VERSION, "provider": "openai", "suite": args.suite, "case": args.case, "models": models,
                 "publication": args.publish,
                 "mode": args.mode or ("custom" if args.tier or args.effort else "full"),
                 "efforts": list(mapped), "effort_map": mapped, "prices": STANDARD_PRICES["openai"]}
    prices = parse_answer(args.rates_file.read_text()) if args.rates_file else {"openai": saved["prices"]}
    prior_basis = None if args.rates_file else saved["prices"].get("publication_basis")
    saved["prices"] = price_card(prices, models.values(), prior_basis)
    return saved


def compare(root, selection, cases):
    """Keep inputs and the client fixed. Reuse the same verification on live and offline paths."""
    groups = defaultdict(list)
    receipts = []
    context = selection["context"]
    for index, ((tier, model), effort) in enumerate(matrix_rules.settings(selection), 1):
        path = root / f"{index:03d}"
        suite = selection["suite"]
        saved = checkpoint.load_cell(path)
        checkpoint.verify_archives(path, saved)
        checkpoint.verify_started_slots(path, saved, len(context["inputs"]))
        batch = regrade(path, cases, saved)
        receipts.append(file_digest(path / "batch.json"))
        if "batch_sha256" in selection and receipts[-1] != selection["batch_sha256"][index - 1]:
            raise ValueError(f"Saved measurement changed in {path}")
        if (batch["suite"], batch["model"], batch["effort"]) != (suite, model, effort):
            raise ValueError(f"Unexpected suite, model or effort in {path}")
        inputs = [a["input_sha256"] for a in batch["attempts"]]
        identity = (batch["client"], batch["revision"], inputs)
        if identity != (context["client"], context["revision"], context["inputs"]):
            raise ValueError(f"Client, revision or participant inputs changed in {path}")
        if index == 1:
            first = batch
        attempts = defaultdict(list)
        for number, attempt in enumerate(batch["attempts"], 1):
            if attempt["status"] not in ("pass", "fail"):
                raise ValueError(f"Incomplete attempt in {path}/{number:03d}")
            trace = path / f"{number:03d}/trace.jsonl"
            usd = trace_cost(trace, selection["prices"]["rates"].get(model))
            attempts[attempt["suite"], attempt["condition"]].append({**attempt, "usd": usd})
        for key, records in attempts.items():
            groups[key].append({"tier": tier, "model": model, "effort": effort, "records": records,
                                **summarize(records)})
    return first, groups, receipts


def publication_context(selection):
    context = selection.get("context", {})
    if not REVISION.fullmatch(context.get("revision", "")):
        raise ValueError("Publication requires a matrix checkpoint from committed measured inputs")
    return context


def publication_evidence(root, selection, cases):
    """Build public observations from the verified saved cells."""
    context = publication_context(selection)
    revision = measured_revision()
    checkpoint.check_revision(context["revision"], revision)
    collection = []
    effort_map = selection["effort_map"]
    receipts = selection.get("batch_sha256")
    if checkpoint.last_numbered_directory(root) > len(selection["models"]) * len(selection["efforts"]):
        raise ValueError("Unexpected cells outside the recorded grid")
    for cell, ((tier, model), effort) in enumerate(matrix_rules.settings(selection), 1):
        path = root / f"{cell:03d}"
        receipt = path / "batch.json"
        if not receipt.is_file():
            if receipts is not None or cell <= selection.get("started_cells", 0) or path.exists():
                raise ValueError(f"Missing checkpoint in {path}")
            continue
        batch = checkpoint.load_cell(path)
        checkpoint.verify_archives(path, batch)
        checkpoint.verify_started_slots(path, batch, len(context["inputs"]))
        header = checkpoint.cell_header(selection, cases, model, effort)
        if any(batch[key] != value for key, value in header.items()):
            raise ValueError(f"Settings or protocol changed in {path}")
        if receipts is not None and file_digest(receipt) != receipts[cell - 1]:
            raise ValueError(f"Saved measurement changed in {path}")
        portable = next(level for level, mapped in effort_map.items() if mapped == effort)
        evidence = observations(path, cases, batch, prices=selection["prices"], tier=tier,
                                portable_effort=portable, expected_inputs=context["inputs"], retryable=True)
        if receipts is not None and (len(evidence) != len(context["inputs"]) or not all(o.verified for o in evidence)):
            raise ValueError(f"Incomplete evidence in finalized batch {path}")
        collection.extend(evidence)
    checkpoint.validate_context(selection, cases, revision, None)
    return collection


def publish_saved(root, selection, cases, directory, pages, emit):
    from infrastructure.report_store import publish

    collection = publication_evidence(root, selection, cases)
    if collection:
        publish(collection, directory, pages=pages)
        emit("published", count=len(collection), path=directory / "latest.json")


def prepare(args, root):
    selection = plan(args, root)
    suite = selection["suite"]
    cases = [case for case in catalog() if suite is None or case.suite == suite]
    if not cases:
        raise ValueError(f"Unknown suite: {suite}")
    if selection.get("case") is not None:
        cases = [case for case in cases if case.name == selection["case"]]
        if len(cases) != 1:
            raise ValueError(f"Unknown case in {suite}: {selection['case']}")
    if args.publish:
        for (_, model), effort in matrix_rules.settings(selection):
            validate_setting(model, effort)
    return selection, cases


def inspect_resume(root, selection, cases, *, publish):
    if publish:
        publication_context(selection)
    revision = checkpoint.resume_revision(selection)
    models, mapped = configured_grid(selection["models"], selection["efforts"])
    if (models, mapped) != (selection["models"], selection["effort_map"]):
        help_text = matrix_rules.recovery(selection["context"])
        raise ValueError(f"Configured tier models or efforts differ from the saved selection. {help_text}")
    batches, uncertain = checkpoint.inspect(root, selection, cases, revision)
    return revision, batches, uncertain


def run(args, root, report, pages, emit):
    selection, cases = prepare(args, root)
    if args.collect and args.publish:
        publish_saved(root, selection, cases, args.publish_dir or SUITE, pages, emit)
        return
    if not args.collect:
        emit("preview", selection=selection, cases=cases, jobs=args.jobs)
        if args.live or args.resume:
            emit("raw_runs", path=root)
            resumed = inspect_resume(root, selection, cases, publish=args.publish) if args.resume else None
            try:
                measure(root, selection, cases, args, resumed)
            except (OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError, KeyboardInterrupt):
                if args.publish and (root / "matrix.json").is_file():
                    saved = checkpoint.load_matrix(root)
                    publish_saved(root, saved, cases, args.publish_dir or SUITE, pages, emit)
                raise
        if args.plan:
            return
    first, groups, receipts = compare(root, selection, cases)
    markdown = report(first, groups, selection)
    if args.live:
        selection["batch_sha256"] = receipts
        checkpoint.save(root / "matrix.json", selection)
        checkpoint.atomic_write(root / "summary.md", markdown)
        emit("report_saved", path=root / "summary.md")
        if args.publish:
            publish_saved(root, selection, cases, args.publish_dir or SUITE, pages, emit)
    else:
        emit("report", markdown=markdown)


def execute(args, report, pages, emit):
    root = args.resume or args.collect
    if not (args.live or args.publish):
        run(args, root, report, pages, emit)
        return
    if root is not None:
        # Reject incompatible evidence before creating the lock or touching the publication.
        root = root.resolve()
        selection, cases = prepare(args, root)
        if args.resume:
            inspect_resume(root, selection, cases, publish=args.publish)
        else:
            publication_evidence(root, selection, cases)
    if args.live and args.publish:
        from infrastructure.report_store import validate_current

        validate_current(args.publish_dir or SUITE)
    if root is None:
        root = Path(tempfile.mkdtemp(prefix="decision-matrix-")).resolve()
    with checkpoint.writer(root):
        run(args, root, report, pages, emit)


PROCESS_ERROR = subprocess.SubprocessError
