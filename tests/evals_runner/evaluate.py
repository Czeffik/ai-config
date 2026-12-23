"""Compare shared rules and skills. Only --live starts Codex sessions."""

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from uuid import uuid4

from decision_collection import collect
from decision_inputs import catalog, measured_revision, protocol, trials
from fact_checks import parse_answer
from artifacts import RUNNER, SUITE
from model_settings import load_config, selection, tier_settings
from participant import invoke, login, submission
from trends import render


LEGACY_REPORT = SUITE / "latest.md"


def publish_decisions(root, cases, *, active_revision=None):
    from decision_publication import observations
    import matrix_checkpoint as checkpoint
    from report_store import publish

    batch = checkpoint.load(root / "batch.json")
    revision = measured_revision()
    if active_revision is not None and revision != active_revision:
        raise ValueError("The measured revision changed during the comparison")
    checkpoint.check_revision(batch["revision"], revision)
    jobs = list(trials(cases))
    inputs = checkpoint.fingerprints(jobs)
    if inputs != batch["inputs"]:
        raise ValueError("Participant inputs changed. " + checkpoint.recovery(batch))
    checkpoint.verify_started_slots(root, batch, len(jobs))
    evidence = observations(root, cases, batch, expected_inputs=inputs)
    if evidence:
        if measured_revision() != revision:
            raise ValueError("The measured revision changed during validation")
        publish(evidence)
        print(f"Published observations: {len(evidence)} · {SUITE / 'latest.json'}")


def measure(cases, model, effort, suite, tier, portable_effort):
    from decision_publication import validate_setting
    import matrix_checkpoint as checkpoint
    from report_store import validate_current

    validate_setting(model, effort)
    validate_current()
    revision = measured_revision()
    jobs = list(trials(cases))
    inputs = checkpoint.fingerprints(jobs)
    if measured_revision() != revision:
        raise ValueError("The measured revision changed during preparation")
    auth = login()
    client = subprocess.check_output(["codex", "--version"], text=True, timeout=15).strip()
    root = Path(tempfile.mkdtemp(prefix="ai-config-eval-")).resolve()
    batch = {"version": 2, "id": uuid4().hex, "utc": checkpoint.utc_now(),
             "revision": revision, "client": client, "model": model, "effort": effort,
             "suite": suite, "tier": tier, "portable_effort": portable_effort, "inputs": inputs,
             "protocol": protocol(cases, model, effort, client), "records": [None] * len(jobs)}
    checkpoint.save(root / "batch.json", batch)
    print(f"Raw runs: {root}", flush=True)
    try:
        for index, (case, condition) in enumerate(jobs, 1):
            if measured_revision() != revision:
                raise ValueError("The measured revision changed during the comparison")
            print(f"{index}/{len(jobs)} {case.suite}/{case.name} · {condition}", flush=True)
            slot = f"{index:03d}"
            checkpoint.grant_attempt(root, batch, slot)
            checkpoint.activate_attempt(root, batch, slot)
            record = invoke(root / slot, case, condition, model, effort, auth)
            checkpoint.retain_receipt(batch, index, record)
            if effort is None and index == 1:
                observed = record["observed"].get("effort")
                batch["observed_effort"] = observed
                batch["protocol"] = protocol(cases, model, effort, client, observed)
            checkpoint.save(root / "batch.json", batch)
            if record["exit_code"]:
                raise ValueError(f"Client failed. See {root}/{slot}/stderr.log. Stopped before further calls.")
            expected = effort or batch.get("observed_effort")
            if submission(root / slot, record, case, model, expected)[0] != "completed":
                raise ValueError(f"Unverified client response, model or effort in attempt {index}. See {root}/batch.json.")
    finally:
        publish_decisions(root, cases, active_revision=revision)
    return collect(root, cases)


def results_cli(argv):
    import report_store

    parser = argparse.ArgumentParser(prog="evaluate.py results", allow_abbrev=False)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--render", action="store_true", help="Regenerate Markdown from the published JSON")
    mode.add_argument("--show", nargs="?", const="", metavar="SCOPE", help="Print sanitized results and advice digests")
    mode.add_argument("--advice", type=Path, metavar="FILE", help="Save advice for current scoped digests")
    args = parser.parse_args(argv)
    if args.render:
        report_store.render()
    elif args.advice is not None:
        report_store.save_advice(args.advice)
    else:
        print(json.dumps(report_store.show(args.show or None), indent=2))
    return 0


def workflow_cli(argv):
    if not argv or argv[0].startswith("-"):
        parser = argparse.ArgumentParser(
            prog="evaluate.py workflow", allow_abbrev=False,
            description="Exercise the delivery workflow with scripted actors and real Git.",
            epilog="Use workflow plan, workflow prepare or workflow import for the measured Shuttle case.",
        )
        parser.add_argument("--docker", action="store_true", help="Use disposable containers and a test volume")
        options = parser.parse_args(argv)
        environment = dict(os.environ, AI_DELIVERY_E2E_DOCKER="1" if options.docker else "0")
        return subprocess.call([sys.executable, "-B", str(RUNNER / "test_pipeline_e2e.py"), "-v"],
                               env=environment)
    from workflow_prepare import prepare_workflow, preview_workflow

    parser = argparse.ArgumentParser(prog="evaluate.py workflow", allow_abbrev=False)
    commands = parser.add_subparsers(dest="action", required=True)
    preview = commands.add_parser("plan", help="Show the Shuttle task and declared teams")
    preview.add_argument("--variant")
    prepare = commands.add_parser("prepare", help="Create an isolated Shuttle project and runtime")
    prepare.add_argument("--variant", required=True)
    prepare.add_argument("--run-id", required=True)
    prepare.add_argument("destination", type=Path)
    import_run = commands.add_parser("import", help="Validate a prepared run and private operator evidence")
    import_run.add_argument("manifest", type=Path)
    import_run.add_argument("status", type=Path)
    import_run.add_argument("evidence", type=Path)
    import_run.add_argument("--publish", action="store_true", help="Refresh published metrics from validated evidence")
    args = parser.parse_args(argv)
    if args.action == "plan":
        print(json.dumps(preview_workflow(args.variant), indent=2))
    elif args.action == "prepare":
        prepare_workflow(args.destination, args.variant, args.run_id)
        print(f"Prepared workflow: {args.destination.resolve()}")
    else:
        from measurements import Rejected
        from report_store import publish
        from workflow_import import import_workflow

        observation = import_workflow(args.manifest, args.status, args.evidence)
        if isinstance(observation, Rejected):
            raise ValueError(observation.message)
        if args.publish:
            publish([observation])
        print(f"{observation.task} · {observation.variant} · {observation.status}")
    return 0


def model_tier(config, model, standard_model):
    from decision_publication import TIERS

    if model == standard_model:
        return "standard"
    matches = [
        tier for tier in TIERS if tier in config["providers"]["openai"]
        and tier_settings(config, tier, "default").model == model
    ]
    return matches[0] if len(matches) == 1 else "custom"


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if argv[:1] == ["workflow"]:
        return workflow_cli(argv[1:])
    if argv[:1] == ["results"]:
        return results_cli(argv[1:])
    if argv[:1] == ["matrix"]:
        from decision_matrix import main as compare_settings
        return compare_settings(argv[1:])
    if argv[:1] == ["delivery"]:
        from delivery import main as compare_projects
        return compare_projects(argv[1:])
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False,
                                     epilog="Use workflow plan for Shuttle teams, matrix --plan for settings or results --help for reporting.")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--plan", action="store_true", help="Validate the catalog and show the trial count offline")
    mode.add_argument("--live", action="store_true", help="Spend model usage on the selected comparisons")
    mode.add_argument("--collect", metavar="BATCH", type=Path, help="Regrade raw attempts offline without publishing")
    parser.add_argument("--publish", action="store_true", help="Refresh results from a validated --collect batch")
    parser.add_argument("--suite", help="Limit a plan or live run to one skill or rules")
    parser.add_argument("--model", help="Participant model ID, defaults to the OpenAI standard tier")
    parser.add_argument("--effort", choices=selection.EFFORTS,
                        help="Defaults to the standard tier's effort, or low if unset or using --model")
    args = parser.parse_args(argv)
    if args.publish and not args.collect:
        parser.error("--publish requires --collect; direct --live runs publish automatically")
    if not (args.live or args.plan) and (args.suite or args.model or args.effort):
        parser.error("Choose --plan or --live to select a suite, model or effort")
    if not (args.live or args.plan or args.collect):
        report = SUITE / "skills.md"
        if not report.exists():
            report = LEGACY_REPORT
        print(report.read_text() if report.exists() else "No published results yet. Use --plan to inspect cases.")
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
        if args.publish:
            publish_decisions(args.collect, cases)
            return 0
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
        tier = model_tier(config, model, standard.model)
        batch = measure(cases, model, effort, suite, tier, standard.portable_effort)
    print(render(batch))
    return 2 if any(attempt["score"] is None for attempt in batch["attempts"]) else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print("Evaluation interrupted. Keep the private batch for collection.", file=sys.stderr)
        sys.exit(130)
    except (OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(f"Evaluation stopped: {error}")
