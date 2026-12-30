"""Compare shared rules and skills. Only --live starts Codex sessions."""

import argparse
import json
from pathlib import Path
import sys

from infrastructure.cli_io import batch_suite, published_report, run_workflow
from infrastructure.decision_collection import collect
from infrastructure.decision_inputs import catalog
from domain.trials import trials
from infrastructure.decision_evaluation import measure, publish_decisions
from infrastructure.model_settings import load_config, selection, tier_settings
from interfaces.trends import render
from interfaces.report_pages import pages


def results_cli(argv):
    import infrastructure.report_store as report_store

    parser = argparse.ArgumentParser(prog="evaluate.py results", allow_abbrev=False)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--render", action="store_true", help="Regenerate Markdown from the published JSON")
    mode.add_argument("--show", nargs="?", const="", metavar="SCOPE", help="Print sanitized results and advice digests")
    mode.add_argument("--advice", type=Path, metavar="FILE", help="Save advice for current scoped digests")
    args = parser.parse_args(argv)
    if args.render:
        report_store.render(pages=pages)
    elif args.advice is not None:
        report_store.save_advice(args.advice, pages=pages)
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
        return run_workflow(options.docker)
    from infrastructure.workflow_prepare import prepare_workflow, preview_workflow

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
        from domain.measurements import Rejected
        from infrastructure.report_store import publish
        from infrastructure.workflow_import import import_workflow

        observation = import_workflow(args.manifest, args.status, args.evidence)
        if isinstance(observation, Rejected):
            raise ValueError(observation.message)
        if args.publish:
            publish([observation], pages=pages)
        print(f"{observation.task} · {observation.variant} · {observation.status}")
    return 0


def model_tier(config, model, standard_model):
    from domain.decision_publication import TIERS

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
        from interfaces.decision_matrix import main as compare_settings
        return compare_settings(argv[1:])
    if argv[:1] == ["experiment"]:
        from interfaces.experiment import main as experiment
        return experiment(argv[1:])
    if argv[:1] == ["compare"]:
        from interfaces.comparison import main as compare_offline
        return compare_offline(argv[1:])
    if argv[:1] == ["delivery"]:
        from interfaces.delivery import main as compare_projects
        return compare_projects(argv[1:])
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False,
                                     epilog="Use compare --plan for offline Wallet comparisons, workflow plan for Shuttle teams, matrix --plan for settings or results --help for reporting.")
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
        report = published_report()
        print(report if report is not None else "No published results yet. Use --plan to inspect cases.")
        return 0
    cases = catalog()
    suite = args.suite
    if args.collect:
        suite = batch_suite(args.collect)
    if suite is not None:
        cases = [c for c in cases if c.suite == suite]
        if not cases:
            parser.error(f"Unknown suite: {suite}")
    if args.collect:
        if args.publish:
            publish_decisions(args.collect, cases, pages=pages)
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
        batch = measure(cases, model, effort, suite, tier, standard.portable_effort, pages)
    print(render(batch))
    return 2 if any(attempt["score"] is None for attempt in batch["attempts"]) else 0
