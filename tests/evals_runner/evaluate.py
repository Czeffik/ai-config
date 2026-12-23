"""Compare shared rules and skills. Only --live starts Codex sessions."""

import argparse
from dataclasses import asdict
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from uuid import uuid4

from benchmark import build_case, grade, PASS_MARK
from fact_checks import parse_answer
from artifacts import CASES_DIR, MEASURED_PATHS, REPO, RUNNER, SUITE
from model_settings import load_config, selection, tier_settings
from participant import SETTINGS, invoke, login, submission
from trends import publish, render


REPORT = SUITE / "latest.md"


def catalog():
    """Require coverage for every implemented skill, while accepting empty placeholders."""
    skills = {p.parent.name for p in (REPO / "skills").glob("*/SKILL.md") if p.read_text().strip()}
    cases = []
    for path in sorted((CASES_DIR / "decisions").glob("*/*.json")):
        try:
            cases.append(build_case(path.parent.name, path.stem, parse_answer(path.read_text())))
        except ValueError as error:
            raise ValueError(f"{path}: {error}") from error
    difference = {case.suite for case in cases} ^ (skills | {"rules"})
    if difference:
        raise ValueError(f"Unmatched skill or suite: {sorted(difference)}")
    return cases


def trials(cases):
    for index, case in enumerate(cases):
        # Reverse adjacent comparisons to vary which condition goes first.
        for condition in (case.conditions if index % 2 == 0 else case.conditions[::-1]):
            yield case, condition


def digest(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def protocol(cases, model, effort, client, observed_effort=None):
    settings = {"version": 1, "cases": [asdict(c) for c in cases], "controls": SETTINGS,
                "threshold": PASS_MARK, "model": model, "effort": effort, "client": client}
    if observed_effort is not None:
        settings["observed_effort"] = observed_effort
    return digest(settings)


def collect(root, cases):
    data = parse_answer((root / "batch.json").read_text())
    model, effort = data["model"], data["effort"]
    observed_effort = data.get("observed_effort")
    if protocol(cases, model, effort, data["client"], observed_effort) != data["protocol"]:
        raise ValueError("Regrade with the original benchmark and participant settings")
    records = data.pop("records")
    if len(records) != len(list(trials(cases))):
        raise ValueError("Incomplete batch. Retain the last published report.")
    attempts = []
    for index, ((case, condition), record) in enumerate(zip(trials(cases), records, strict=True), 1):
        if (case.suite, case.name, condition) != (record["suite"], record["case"], record["condition"]):
            raise ValueError("Inconsistent attempt order or conditions")
        directory = root / f"{index:03d}"
        state, answer, tokens, loaded = submission(directory, record, case, model, effort or observed_effort)
        attempts.append({**record, "tokens": tokens, "loaded": loaded, **grade(case, answer, state)})
    return {**data, "attempts": attempts}


def measured_revision():
    changes = subprocess.check_output(
        ["git", "status", "--porcelain", "--untracked-files=all", "--", *MEASURED_PATHS], cwd=REPO, text=True)
    if changes:
        raise ValueError(f"Commit the measured inputs before publishing a full comparison:\n{changes}")
    return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=REPO, text=True).strip()


def measure(cases, model, effort, suite, *, root=None):
    revision = "local preview" if suite else measured_revision()
    auth = login()
    client = subprocess.check_output(["codex", "--version"], text=True, timeout=15).strip()
    if root is None:
        root = Path(tempfile.mkdtemp(prefix="ai-config-eval-")).resolve()
        print(f"Raw runs: {root}", flush=True)
    else:
        root.mkdir(mode=0o700)
    jobs = list(trials(cases))
    batch = {"id": uuid4().hex, "utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
             "revision": revision, "client": client, "model": model, "effort": effort,
             "suite": suite, "protocol": protocol(cases, model, effort, client), "records": []}
    for index, (case, condition) in enumerate(jobs, 1):
        print(f"{index}/{len(jobs)} {case.suite}/{case.name} · {condition}", flush=True)
        record = invoke(root / f"{index:03d}", case, condition, model, effort, auth)
        batch["records"].append(record)
        if effort is None and index == 1:
            observed = record["observed"].get("effort")
            batch["observed_effort"] = observed
            batch["protocol"] = protocol(cases, model, effort, client, observed)
        (root / "batch.json").write_text(json.dumps(batch, indent=2) + "\n")
        if record["exit_code"]:
            raise ValueError(f"Client failed. See {root}/{index:03d}/stderr.log. Stopped before further calls.")
        expected = effort or batch.get("observed_effort")
        if submission(root / f"{index:03d}", record, case, model, expected)[0] != "completed":
            raise ValueError(f"Unverified client response, model or effort in attempt {index}. See {root}/batch.json.")
    if not suite and measured_revision() != revision:
        raise ValueError("The measured revision changed during the comparison")
    return collect(root, cases)


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if argv[:1] == ["workflow"]:
        parser = argparse.ArgumentParser(description="Exercise the delivery workflow with scripted actors and real Git.")
        parser.add_argument("--docker", action="store_true", help="Use disposable containers and a test volume")
        options = parser.parse_args(argv[1:])
        environment = dict(os.environ, AI_DELIVERY_E2E_DOCKER="1" if options.docker else "0")
        return subprocess.call([sys.executable, "-B", str(RUNNER / "test_pipeline_e2e.py"), "-v"],
                               env=environment)
    if argv[:1] == ["matrix"]:
        from decision_matrix import main as compare_settings
        return compare_settings(argv[1:])
    if argv[:1] == ["delivery"]:
        from delivery import main as compare_projects
        return compare_projects(argv[1:])
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False,
                                     epilog="Use workflow for offline E2E, matrix --plan for settings or delivery --plan for projects.")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--plan", action="store_true", help="Validate the catalog and show the trial count offline")
    mode.add_argument("--live", action="store_true", help="Spend model usage on the selected comparisons")
    mode.add_argument("--collect", metavar="BATCH", type=Path, help="Regrade raw attempts offline without publishing")
    parser.add_argument("--suite", help="Limit a plan or live preview to one skill or rules")
    parser.add_argument("--model", help="Participant model ID, defaults to the OpenAI standard tier")
    parser.add_argument("--effort", choices=selection.EFFORTS,
                        help="Defaults to the standard tier's effort, or low if unset or using --model")
    args = parser.parse_args(argv)
    if not (args.live or args.plan) and (args.suite or args.model or args.effort):
        parser.error("Choose --plan or --live to select a suite, model or effort")
    if not (args.live or args.plan or args.collect):
        print(REPORT.read_text() if REPORT.exists() else "No complete baseline yet. Use --plan to inspect cases.", end="\n")
        return 0
    cases = catalog()
    suite = args.suite
    if args.collect:
        suite = parse_answer((args.collect / "batch.json").read_text())["suite"]
    if suite is not None:
        cases = [c for c in cases if c.suite == suite]
        if not cases:
            parser.error(f"Unknown suite: {suite}")
    if args.collect:
        batch = collect(args.collect, cases)
    else:
        config = load_config()
        standard = tier_settings(config, "standard", args.effort or ("low" if args.model else None))
        if standard.portable_effort is None:
            standard = tier_settings(config, "standard", "low")
        model, effort = args.model or standard.model, standard.effort
        label = f"{effort} effort" if effort is not None else "client default effort"
        print(f"{len(list(trials(cases)))} attempts · {model} · {label}", flush=True)
        if args.plan:
            for case in cases:
                print(f"{case.suite}/{case.name} · {', '.join(case.conditions)} · {len(case.checks)} checks")
            return 0
        batch = measure(cases, model, effort, suite)
    if any(a["score"] is None for a in batch["attempts"]):
        print(render(batch))
        return 2
    if args.live and not suite:
        publish(REPORT, batch)
        print(f"Report: {REPORT}")
    else:
        print(render(batch))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(f"Evaluation stopped: {error}")
