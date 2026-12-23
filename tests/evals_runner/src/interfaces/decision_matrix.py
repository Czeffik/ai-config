"""Compare the deterministic decision suites across OpenAI tiers. Only --live starts Codex."""

import argparse
from decimal import InvalidOperation
from pathlib import Path
import sys

from domain.decision_publication import EFFORTS, TIERS
from domain.matrix_results import candidates, has_repeated_settings
from domain.price_card import price_card
from domain.pricing import TOKEN_TYPES
from domain.trials import trials
import domain.matrix_checkpoint as matrix_rules
from infrastructure.decision_matrix import execute, PROCESS_ERROR
from interfaces.trends import CONDITIONS, row
from interfaces.report_pages import pages

MODES = {"quick": (TIERS[:2], ("low",)), "screening": (TIERS, ("low",)), "full": (TIERS, EFFORTS)}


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


def emit(event, **data):
    if event == "preview":
        selection, cases = data["selection"], data["cases"]
        models, efforts = selection["models"], selection["efforts"]
        count = len(list(trials(cases))) * len(models) * len(efforts)
        print(f"{count} attempts · {', '.join(sorted({case.suite for case in cases}))}")
        print(f"Mode {selection.get('mode', 'legacy')} · concurrent case limit {min(data['jobs'], len(cases))}")
        if selection.get("case"):
            print(f"Case · {selection['case']}")
        print(f"OpenAI · {selection['prices']['basis']}")
        mapped = matrix_rules.effort_map(selection)
        labels = [effort if mapped[effort] == effort else f"{effort} ({mapped[effort]})" for effort in efforts]
        for tier, model in models.items():
            note = "" if model in selection["prices"]["rates"] else " · unpriced"
            print(f"{tier} · {model} · {', '.join(labels)}{note}")
    elif event == "raw_runs":
        print(f"Raw runs: {data['path']}", flush=True)
    elif event == "report_saved":
        print(f"Report: {data['path']}")
    elif event == "published":
        print(f"Published observations: {data['count']} · {data['path']}")
    elif event == "report":
        print(data["markdown"], end="")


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


def main(argv=None):
    args = arguments(argv)
    try:
        execute(args, report, pages, emit)
        return 0
    except (OSError, KeyError, TypeError, ValueError, InvalidOperation, PROCESS_ERROR, KeyboardInterrupt) as error:
        print(f"Decision matrix stopped: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
