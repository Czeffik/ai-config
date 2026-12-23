"""Compare the deterministic decision suites across OpenAI tiers. Only --live starts Codex."""

import argparse
from collections import defaultdict
from decimal import InvalidOperation
from pathlib import Path
from statistics import mean
import subprocess
import sys
import tempfile

from decision_collection import collect
from decision_inputs import catalog, measured_revision, trials
from artifacts import SUITE, file_digest
from decision_publication import EFFORTS, TIERS, observations, pricing_identity, validate_setting
from measurements import REVISION
import matrix_checkpoint as checkpoint
from matrix_run import attempt_cost, measure, trace_cost
from account_usage import STANDARD_PRICES, TOKEN_TYPES, cost_usd
from benchmark import nonempty
from fact_checks import parse_answer
from model_settings import configured_grid, require_distinct_efforts
from trends import CONDITIONS, row


MODES = {"quick": (TIERS[:2], ("low",)), "screening": (TIERS, ("low",)), "full": (TIERS, EFFORTS)}


def price_card(prices, models, prior_basis=None):
    card = prices.get("openai")
    if not isinstance(card, dict) or not nonempty(card.get("basis")) or not isinstance(card.get("rates"), dict):
        raise ValueError("Supply the OpenAI price basis and rates per million tokens")
    rates = {}
    for model in models:
        if model in card["rates"]:
            rates[model] = card["rates"][model]
            # Reject malformed tariffs before any paid calls, but allow genuinely unpriced models.
            try:
                cost_usd(dict.fromkeys(TOKEN_TYPES, 0), rates[model])
            except (InvalidOperation, KeyError, TypeError, ValueError) as error:
                raise ValueError(f"Invalid rates for {model}") from error
    dates = card.get("effective_dates", {})
    if not isinstance(dates, dict):
        raise ValueError("Invalid price effective-date inventory")
    metadata = {key: card[key] for key in ("as_of", "effective_dates") if key in card}
    return {"basis": card["basis"], "rates": rates,
            "publication_basis": prior_basis or pricing_identity(card), **metadata}


def plan(args):
    if args.collect or args.resume:
        saved = checkpoint.load((args.collect or args.resume) / "matrix.json", legacy=True)
        if saved["version"] not in (1, 2) or saved["provider"] != "openai":
            raise ValueError("Unsupported decision matrix protocol")
        models, efforts = saved["models"], saved["efforts"]
        if (not isinstance(models, dict) or not models or not set(models) <= set(TIERS)
                or not all(map(nonempty, models.values())) or not isinstance(efforts, list)
                or not efforts or len(efforts) != len(set(efforts)) or not set(efforts) <= set(EFFORTS)):
            raise ValueError("Invalid recorded tiers or efforts")
        mapped = checkpoint.effort_map(saved)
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
        saved = {"version": 2, "provider": "openai", "suite": args.suite, "case": args.case, "models": models,
                 "publication": args.publish,
                 "mode": args.mode or ("custom" if args.tier or args.effort else "full"),
                 "efforts": list(mapped), "effort_map": mapped, "prices": STANDARD_PRICES["openai"]}
    prices = parse_answer(args.rates_file.read_text()) if args.rates_file else {"openai": saved["prices"]}
    prior_basis = None if args.rates_file else saved["prices"].get("publication_basis")
    saved["prices"] = price_card(prices, models.values(), prior_basis)
    return saved


def summarize(attempts):
    passed = sum(a["status"] == "pass" for a in attempts)
    usd = sum(a["usd"] for a in attempts) if all(a["usd"] is not None for a in attempts) else None
    tokens = sum(a["tokens"] for a in attempts) if all(a["tokens"] is not None for a in attempts) else None
    missed = sum(c["critical"] and c["status"] == "fail" for a in attempts for c in a["checks"])
    return {"score": mean(a["score"] for a in attempts), "passed": passed, "count": len(attempts),
            "critical": missed, "reads": sum(a["loaded"] is True for a in attempts),
            "seconds": sum(a["seconds"] for a in attempts), "tokens": tokens, "usd": usd,
            "per_pass": usd / passed if passed and usd is not None else None}


def compare(root, selection, cases):
    """Keep inputs and the client fixed. Reuse the same verification on live and offline paths."""
    groups = defaultdict(list)
    receipts = []
    reference = None
    for index, ((tier, model), effort) in enumerate(checkpoint.settings(selection), 1):
        path = root / f"{index:03d}"
        suite = selection["suite"]
        if selection["version"] == 2:
            checkpoint.load(path / "batch.json")
        batch = collect(path, cases)
        receipts.append(file_digest(path / "batch.json"))
        if "batch_sha256" in selection and receipts[-1] != selection["batch_sha256"][index - 1]:
            raise ValueError(f"Saved measurement changed in {path}")
        if (batch["suite"], batch["model"], batch["effort"]) != (suite, model, effort):
            raise ValueError(f"Unexpected suite, model or effort in {path}")
        inputs = [a["input_sha256"] for a in batch["attempts"]]
        identity = (batch["client"], batch["revision"], inputs)
        if selection["version"] == 2:
            context = selection["context"]
            if identity != (context["client"], context["revision"], context["inputs"]):
                raise ValueError(f"Client, revision or participant inputs changed in {path}")
        if reference is None:
            reference, first = identity, batch
        elif identity != reference:
            raise ValueError("Client, revision or participant inputs differ across settings")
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


def has_repeated_settings(results):
    return len({(r["model"], r["effort"]) for r in results}) != len(results)


def candidates(results):
    """Only highlight fully accepted options within a completely priced comparison."""
    if len(results) < 2 or has_repeated_settings(results) or any(r["usd"] is None for r in results):
        return []
    accepted = [r for r in results if r["passed"] == r["count"]]
    if not accepted:
        return []
    best = min((-r["score"], r["usd"]) for r in accepted)
    return [r for r in accepted if (-r["score"], r["usd"]) == best]


def dollars(amount):
    return None if amount is None else format(amount, ".8f")


def report(first, groups, selection):
    prices = selection["prices"]
    lines = ["# Decision matrix", "",
             f"Started {first['utc']} · OpenAI · {first['client']} · {first['revision']}", "",
             "All settings use the same cases and inputs. Each case counts equally. A pass requires "
             "80 points and every critical check. Totals include failed answers. USD per pass divides "
             "the total by the number of passes. Critical misses count failed critical checks. "
             "Reads count confirmed skill reads. A dash means unavailable or inapplicable.", "",
             "## Matched results", "",
             row("Suite", "Condition", "Tier", "Model", "Effort", "Mean / 100", "Pass", "Critical misses", "Reads", "Seconds",
                 "Tokens", "Est. USD", "USD per pass"),
             row(*(["---"] * 5 + ["---:"] * 8))]
    if selection.get("case"):
        lines[2:2] = [f"Single case · {selection['suite']} / {selection['case']}", ""]
    if "elapsed" in selection:
        seconds = sum(result["seconds"] for results in groups.values() for result in results)
        lines[2:2] = [f"Mode {selection.get('mode', 'legacy')} · wall time {selection['elapsed']:.1f}s "
                      f"including pauses · summed participant time {seconds:.2f}s", ""]
        if selection["runs"][-1]["revision"] != first["revision"]:
            lines[2:2] = [f"Original input revision retained. Final runner revision {selection['runs'][-1]['revision']}.", ""]
        if selection["interrupted"]:
            lines[2:2] = [f"Partial cost coverage. Excluded {selection['interrupted']} archived "
                          "attempt(s) with unknown usage. No cost recommendation.", ""]
    options = []
    for (suite, condition), results in sorted(groups.items()):
        for result in results:
            lines.append(row(suite, CONDITIONS[condition], result["tier"], result["model"], result["effort"],
                             f"{result['score']:.1f}", f"{result['passed']}/{result['count']}",
                             result["critical"], result["reads"] if condition == "skill" else None,
                             f"{result['seconds']:.2f}", result["tokens"], dollars(result["usd"]),
                             dollars(result["per_pass"])))
        for result in ([] if selection.get("interrupted") else candidates(results)):
            options.append(row(suite, CONDITIONS[condition], result["tier"], result["model"], result["effort"]))
    lines += ["", "## Candidates for review", "",
              "Among settings passing every case, these have the highest mean score, with ties broken by "
              "lower total cost. Comparisons need at least two settings and prices for every setting. "
              "This single observation per case covers only these decision tasks. Defaults remain unchanged.", ""]
    if any(has_repeated_settings(results) for results in groups.values()):
        lines += ["Groups with repeated model and effort settings are ineligible for a candidate.", ""]
    if options:
        lines += [row("Suite", "Condition", "Tier", "Model", "Effort"), row(*["---"] * 5), *options]
    else:
        lines.append("No qualifying comparison.")
    lines += ["", "## Individual decisions", "",
              "Rules cases exercise the linked standards together. A result cannot isolate a single rule file.", "",
              row("Suite / case", "Condition", "Tier", "Effort", "Score", "Result", "Seconds", "Tokens",
                  "Est. USD", "Missed checks"), row(*["---"] * 10)]
    for (suite, condition), results in sorted(groups.items()):
        for result in results:
            for attempt in result["records"]:
                missed = [c["name"] for c in attempt["checks"] if c["status"] == "fail"]
                lines.append(row(f"{suite} / {attempt['case']}", CONDITIONS[condition], result["tier"],
                                 result["effort"], attempt["score"], attempt["status"], attempt["seconds"],
                                 attempt["tokens"], dollars(attempt["usd"]), ", ".join(missed) or None))
    lines += ["", "## Pricing", "", prices["basis"], "",
              "Each attempt uses one agent. Tokens are CLI input including cached input, plus output. "
              "The estimates use USD per million tokens. Missing rates or cache counts, cache writes "
              "and attempts above 100,000 input tokens leave the total unpriced.", "",
              row("Model", "Uncached input", "Cached input", "Output"), row("---", "---:", "---:", "---:")]
    for model in dict.fromkeys(selection["models"].values()):
        rates = prices["rates"].get(model, {})
        lines.append(row(model, *(rates.get(key) for key in TOKEN_TYPES)))
    return "\n".join(lines) + "\n"


def arguments(argv):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--plan", action="store_true", help="List settings and count attempts without calling Codex")
    mode.add_argument("--live", action="store_true", help="Spend model usage on the selected attempts")
    mode.add_argument("--collect", metavar="BATCH", type=Path, help="Regrade the saved matrix offline")
    parser.add_argument("--mode", choices=MODES, help="Choose a predefined grid. Default: full")
    parser.add_argument("--publish", action="store_true", help="Publish validated evidence from a live or saved run")
    parser.add_argument("--publish-dir", type=Path, help="Override the report directory for publication")
    parser.add_argument("--jobs", type=int, help="Maximum concurrent cases within a setting. Default: 1")
    parser.add_argument("--resume", metavar="BATCH", type=Path, help="Inspect with --plan or continue with --live")
    parser.add_argument("--retry-incomplete", action="store_true",
                        help="Archive and retry ambiguous attempts. May duplicate usage")
    parser.add_argument("--suite", help="Limit to one skill or rules")
    parser.add_argument("--case", help="Limit the selected suite to a single case name from evaluate.py --plan")
    parser.add_argument("--tier", choices=TIERS, action="append", help="Repeat to select tiers. Defaults to all")
    parser.add_argument("--effort", choices=EFFORTS, action="append", help="Repeat to select efforts. Defaults to all")
    parser.add_argument("--rates-file", type=Path, help="Use an OpenAI USD price card, including for offline repricing")
    args = parser.parse_args(argv)
    if args.publish and (args.plan or args.collect and args.rates_file):
        parser.error("--publish requires --live or --collect at the saved prices")
    if args.publish_dir and not args.publish:
        parser.error("--publish-dir requires --publish")
    if args.collect and (args.resume or args.jobs is not None):
        parser.error("Collection cannot resume or schedule calls")
    if args.jobs is not None and args.jobs < 1:
        parser.error("--jobs must be positive")
    args.jobs = args.jobs or 1
    if (args.collect or args.resume) and any((args.suite, args.case, args.tier, args.effort, args.mode)):
        parser.error("Use the recorded suite, cases, tiers and efforts")
    if args.retry_incomplete and not (args.live and args.resume):
        parser.error("--retry-incomplete requires --live --resume")
    if args.resume and args.rates_file:
        parser.error("Resume uses the recorded prices. Reprice offline with --collect")
    if args.mode and (args.effort or args.tier):
        parser.error("Choose either --mode or explicit tiers and efforts")
    if args.case is not None and not args.suite:
        parser.error("--case requires --suite")
    return args


def publication_context(selection):
    context = selection.get("context", {})
    if selection["version"] != 2 or not REVISION.fullmatch(context.get("revision", "")):
        raise ValueError("Publication requires a matrix checkpoint from committed measured inputs")
    return context


def publish_saved(root, selection, cases, directory):
    """Revalidate all cells before allowing any public snapshot change."""
    from report_store import publish

    context = publication_context(selection)
    revision = measured_revision()
    checkpoint.check_revision(context["revision"], revision)
    checkpoint.validate_context(root, selection, cases, revision, None)
    collection = []
    effort_map = checkpoint.effort_map(selection)
    receipts = selection.get("batch_sha256")
    if checkpoint.last_numbered_directory(root) > len(selection["models"]) * len(selection["efforts"]):
        raise ValueError("Unexpected cells outside the recorded grid")
    for cell, ((tier, model), effort) in enumerate(checkpoint.settings(selection), 1):
        path = root / f"{cell:03d}"
        receipt = path / "batch.json"
        if not receipt.is_file():
            if receipts is not None or cell <= selection.get("started_cells", 0) or path.exists():
                raise ValueError(f"Missing checkpoint in {path}")
            continue
        batch = checkpoint.load(receipt)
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
    if collection:
        publish(collection, directory)
        print(f"Published observations: {len(collection)} · {directory / 'latest.json'}")


def run(args, root):
    selection = plan(args)
    suite = selection["suite"]
    resume_revision = None
    if args.resume:
        if args.publish:
            publication_context(selection)
        resume_revision = checkpoint.resume_revision(root, selection)
        models, mapped = configured_grid(selection["models"], selection["efforts"])
        if (models, mapped) != (selection["models"], checkpoint.effort_map(selection)):
            help_text = checkpoint.recovery(checkpoint.resume_context(root, selection))
            raise ValueError(f"Configured tier models or efforts differ from the saved selection. {help_text}")
    cases = [case for case in catalog() if suite is None or case.suite == suite]
    if not cases:
        raise ValueError(f"Unknown suite: {suite}")
    if selection.get("case") is not None:
        cases = [case for case in cases if case.name == selection["case"]]
        if len(cases) != 1:
            raise ValueError(f"Unknown case in {suite}: {selection['case']}")
    if args.publish:
        for (_, model), effort in checkpoint.settings(selection):
            validate_setting(model, effort)
    if args.collect and args.publish:
        publish_saved(root, selection, cases, args.publish_dir or SUITE)
        return
    if not args.collect:
        models, efforts = selection["models"], selection["efforts"]
        count = len(list(trials(cases))) * len(models) * len(efforts)
        print(f"{count} attempts · {', '.join(sorted({case.suite for case in cases}))}")
        print(f"Mode {selection.get('mode', 'legacy')} · concurrent case limit {min(args.jobs, len(cases))}")
        if selection.get("case"):
            print(f"Case · {selection['case']}")
        print(f"OpenAI · {selection['prices']['basis']}")
        mapped = checkpoint.effort_map(selection)
        labels = [effort if mapped[effort] == effort else f"{effort} ({mapped[effort]})" for effort in efforts]
        for tier, model in models.items():
            note = "" if model in selection["prices"]["rates"] else " · unpriced"
            print(f"{tier} · {model} · {', '.join(labels)}{note}")
        if args.live or args.resume:
            print(f"Raw runs: {root}", flush=True)
            try:
                measure(root, selection, cases, args, resume_revision)
            except (OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError, KeyboardInterrupt):
                if args.publish and (root / "matrix.json").is_file():
                    saved = checkpoint.load(root / "matrix.json")
                    publish_saved(root, saved, cases, args.publish_dir or SUITE)
                raise
        if args.plan:
            return
    first, groups, receipts = compare(root, selection, cases)
    markdown = report(first, groups, selection)
    if args.live:
        selection["batch_sha256"] = receipts
        checkpoint.save(root / "matrix.json", selection)
        checkpoint.atomic_write(root / "summary.md", markdown)
        print(f"Report: {root / 'summary.md'}")
        if args.publish:
            publish_saved(root, selection, cases, args.publish_dir or SUITE)
    else:
        print(markdown, end="")


def main(argv=None):
    args = arguments(argv)
    try:
        root = args.resume or args.collect
        if args.live:
            if args.publish:
                from report_store import validate_current

                validate_current(args.publish_dir or SUITE)
            root = root.resolve() if root else Path(tempfile.mkdtemp(prefix="decision-matrix-")).resolve()
            with checkpoint.writer(root):
                run(args, root)
        elif args.publish:
            with checkpoint.writer(root):
                run(args, root)
        else:
            run(args, root)
        return 0
    except (OSError, KeyError, TypeError, ValueError, InvalidOperation, subprocess.SubprocessError, KeyboardInterrupt) as error:
        print(f"Decision matrix stopped: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
