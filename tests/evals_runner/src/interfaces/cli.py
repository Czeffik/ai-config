"""Compare shared rules and skills. Only --live starts Codex sessions."""

import argparse
import json
from pathlib import Path
import sys

from domain.decision_publication import TIERS
from domain.model_selection import EFFORTS
from domain.trials import trials
from infrastructure.cli_io import batch_suite, published_report
from infrastructure.decision_collection import collect
from infrastructure.decision_inputs import catalog
from infrastructure.decision_evaluation import measure, publish_decisions
from infrastructure.model_settings import load_config, tier_settings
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


def model_tier(config, model, standard_model):
    if model == standard_model:
        return "standard"
    matches = [
        tier for tier in TIERS if tier in config["providers"]["openai"]
        and tier_settings(config, tier, "default").model == model
    ]
    return matches[0] if len(matches) == 1 else "custom"


def decision_arguments(argv):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False,
                                     epilog="Use compare --plan for offline Wallet comparisons, delivery --plan for Shuttle teams, matrix --plan for settings or results --help for reporting.")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--plan", action="store_true", help="Validate the catalog and show the trial count offline")
    mode.add_argument("--live", action="store_true", help="Spend model usage on the selected comparisons")
    mode.add_argument("--collect", metavar="BATCH", type=Path, help="Regrade raw attempts offline without publishing")
    parser.add_argument("--publish", action="store_true", help="Refresh results from a validated --collect batch")
    parser.add_argument("--suite", help="Limit a plan or live run to one skill or rules")
    parser.add_argument("--model", help="Participant model ID, defaults to the OpenAI standard tier")
    parser.add_argument("--effort", choices=EFFORTS,
                        help="Defaults to the standard tier's effort, or low if unset or using --model")
    args = parser.parse_args(argv)
    if args.publish and not args.collect:
        parser.error("--publish requires --collect; direct --live runs publish automatically")
    if not (args.live or args.plan) and (args.suite or args.model or args.effort):
        parser.error("Choose --plan or --live to select a suite, model or effort")
    return parser, args


def selected_cases(parser, suite):
    cases = catalog()
    if suite is None:
        return cases
    selected = [case for case in cases if case.suite == suite]
    if not selected:
        parser.error(f"Unknown suite: {suite}")
    return selected


def standard_settings(config, args):
    effort = args.effort or ("low" if args.model else None)
    standard = tier_settings(config, "standard", effort)
    if standard.portable_effort is None:
        return tier_settings(config, "standard", "low")
    return standard


def show_outcome(batch):
    print(render(batch))
    return 2 if any(attempt["score"] is None for attempt in batch["attempts"]) else 0


def decisions(argv):
    parser, args = decision_arguments(argv)
    if not (args.live or args.plan or args.collect):
        report = published_report()
        print(report if report is not None else "No published results yet. Use --plan to inspect cases.")
        return 0
    if args.collect:
        cases = selected_cases(parser, batch_suite(args.collect))
        if args.publish:
            publish_decisions(args.collect, cases, pages=pages)
            return 0
        return show_outcome(collect(args.collect, cases))

    cases = selected_cases(parser, args.suite)
    config = load_config()
    standard = standard_settings(config, args)
    model, effort = args.model or standard.model, standard.effort
    label = f"{effort} effort" if effort is not None else "client default effort"
    print(f"{sum(1 for _ in trials(cases))} attempts · {model} · {label}", flush=True)
    if args.plan:
        for case in cases:
            print(f"{case.suite}/{case.name} · {', '.join(case.conditions)} · {len(case.checks)} checks")
        return 0
    tier = model_tier(config, model, standard.model)
    return show_outcome(measure(cases, model, effort, args.suite, tier, standard.portable_effort, pages))


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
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
    return decisions(argv)
