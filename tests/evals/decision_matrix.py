"""Compare the deterministic decision suites across OpenAI tiers. Only --live starts Codex."""

import argparse
from collections import defaultdict
from decimal import Decimal, InvalidOperation
from itertools import product
import json
from pathlib import Path
from statistics import mean
import subprocess
import sys
import tempfile

import evaluate
from account_usage import STANDARD_PRICES, TOKEN_TYPES, cost_usd
from artifacts import REPO, file_digest
from benchmark import nonempty
from fact_checks import parse_answer
from trends import CONDITIONS, row


TIERS = ("lightweight", "standard", "advanced", "frontier")
EFFORTS = ("low", "medium", "high")


def configured_models(tiers):
    mapped = parse_answer((REPO / "config/models.json").read_text())["providers"]["openai"]
    models = {}
    for tier in dict.fromkeys(tiers):
        setting = mapped.get(tier)
        model = setting.get("model") if isinstance(setting, dict) else setting
        if not nonempty(model):
            raise ValueError(f"No OpenAI model configured for {tier}")
        models[tier] = model
    return models


def price_card(prices, models):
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
    return {"basis": card["basis"], "rates": rates}


def plan(args):
    if args.collect:
        saved = parse_answer((args.collect / "matrix.json").read_text())
        if saved["version"] != 1 or saved["provider"] != "openai":
            raise ValueError("Unsupported decision matrix protocol")
        models, efforts = saved["models"], saved["efforts"]
        if (not isinstance(models, dict) or not models or not set(models) <= set(TIERS)
                or not all(map(nonempty, models.values())) or not isinstance(efforts, list)
                or not efforts or len(efforts) != len(set(efforts)) or not set(efforts) <= set(EFFORTS)):
            raise ValueError("Invalid recorded tiers or efforts")
        if len(saved.get("batch_sha256", [])) != len(models) * len(efforts):
            raise ValueError("Incomplete decision matrix")
    else:
        models = configured_models(args.tier or TIERS)
        saved = {"version": 1, "provider": "openai", "suite": args.suite, "case": args.case, "models": models,
                 "efforts": list(dict.fromkeys(args.effort or EFFORTS)), "prices": STANDARD_PRICES["openai"]}
    prices = parse_answer(args.rates_file.read_text()) if args.rates_file else {"openai": saved["prices"]}
    saved["prices"] = price_card(prices, models.values())
    return saved


def attempt_cost(events, rates):
    """Price a verified single-agent, single-turn trace conservatively at short-context rates."""
    if rates is None or sum(event.get("type") == "turn.completed" for event in events) != 1:
        return None
    if any(event.get("item", {}).get("receiver_thread_ids") for event in events):
        return None
    usage = events[-1].get("usage") or {}
    inputs, cached, outputs = (usage.get(k) for k in ("input_tokens", "cached_input_tokens", "output_tokens"))
    if (any(type(n) is not int or n < 0 for n in (inputs, cached, outputs))
            or not cached <= inputs <= 100_000 or usage.get("cache_write_input_tokens", 0) != 0):
        return None
    counts = {"uncached_input": inputs - cached, "cached_input": cached, "output": outputs}
    return Decimal(cost_usd(counts, rates))


def summarize(attempts):
    passed = sum(a["status"] == "pass" for a in attempts)
    usd = sum(a["usd"] for a in attempts) if all(a["usd"] is not None for a in attempts) else None
    tokens = sum(a["tokens"] for a in attempts) if all(a["tokens"] is not None for a in attempts) else None
    missed = sum(c["critical"] and c["status"] == "fail" for a in attempts for c in a["checks"])
    return {"score": mean(a["score"] for a in attempts), "passed": passed, "count": len(attempts),
            "critical": missed, "reads": sum(a["loaded"] is True for a in attempts),
            "seconds": sum(a["seconds"] for a in attempts), "tokens": tokens, "usd": usd,
            "per_pass": usd / passed if passed and usd is not None else None}


def compare(root, selection, cases, live):
    """Keep inputs and the client fixed. Reuse the same verification on live and offline paths."""
    groups = defaultdict(list)
    receipts = []
    reference = None
    cells = product(selection["models"].items(), selection["efforts"])
    for index, ((tier, model), effort) in enumerate(cells, 1):
        path = root / f"{index:03d}"
        suite = selection["suite"]
        if live:
            print(f"{index:03d} · {tier} · {model} · {effort}", flush=True)
            batch = evaluate.measure(cases, model, effort, suite, root=path)
        else:
            batch = evaluate.collect(path, cases)
        receipts.append(file_digest(path / "batch.json"))
        if not live and receipts[-1] != selection["batch_sha256"][index - 1]:
            raise ValueError(f"Saved measurement changed in {path}")
        if (batch["suite"], batch["model"], batch["effort"]) != (suite, model, effort):
            raise ValueError(f"Unexpected suite, model or effort in {path}")
        inputs = [a["input_sha256"] for a in batch["attempts"]]
        identity = (batch["client"], batch["revision"], inputs)
        if reference is None:
            reference, first = identity, batch
        elif identity != reference:
            raise ValueError("Client, revision or participant inputs differ across settings")
        attempts = defaultdict(list)
        for number, attempt in enumerate(batch["attempts"], 1):
            if attempt["status"] not in ("pass", "fail"):
                raise ValueError(f"Incomplete attempt in {path}/{number:03d}")
            trace = path / f"{number:03d}/trace.jsonl"
            events = [parse_answer(line) for line in trace.read_text().splitlines()]
            usd = attempt_cost(events, selection["prices"]["rates"].get(model))
            attempts[attempt["suite"], attempt["condition"]].append({**attempt, "usd": usd})
        for key, records in attempts.items():
            groups[key].append({"tier": tier, "model": model, "effort": effort, "records": records,
                                **summarize(records)})
    return first, groups, receipts


def candidates(results):
    """Only highlight fully accepted options within a completely priced comparison."""
    if len(results) < 2 or any(r["usd"] is None for r in results):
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
    options = []
    for (suite, condition), results in sorted(groups.items()):
        for result in results:
            lines.append(row(suite, CONDITIONS[condition], result["tier"], result["model"], result["effort"],
                             f"{result['score']:.1f}", f"{result['passed']}/{result['count']}",
                             result["critical"], result["reads"] if condition == "skill" else None,
                             f"{result['seconds']:.2f}", result["tokens"], dollars(result["usd"]),
                             dollars(result["per_pass"])))
        for result in candidates(results):
            options.append(row(suite, CONDITIONS[condition], result["tier"], result["model"], result["effort"]))
    lines += ["", "## Candidates for review", "",
              "Among settings passing every case, these have the highest mean score, with ties broken by "
              "lower total cost. Comparisons need at least two settings and prices for every setting. "
              "This single observation per case covers only these decision tasks. Defaults remain unchanged.", ""]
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


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--plan", action="store_true", help="List settings and count attempts without calling Codex")
    mode.add_argument("--live", action="store_true", help="Spend model usage on the selected attempts")
    mode.add_argument("--collect", metavar="BATCH", type=Path, help="Regrade the saved matrix offline")
    parser.add_argument("--suite", help="Limit to one skill or rules")
    parser.add_argument("--case", help="Limit the selected suite to a single case name from evaluate.py --plan")
    parser.add_argument("--tier", choices=TIERS, action="append", help="Repeat to select tiers. Defaults to all")
    parser.add_argument("--effort", choices=EFFORTS, action="append", help="Repeat to select efforts. Defaults to all")
    parser.add_argument("--rates-file", type=Path, help="Use an OpenAI USD price card, including for offline repricing")
    args = parser.parse_args(argv)
    if args.collect and any((args.suite, args.case, args.tier, args.effort)):
        parser.error("Collection uses the recorded suite, cases, tiers and efforts")
    if args.case is not None and not args.suite:
        parser.error("--case requires --suite")
    try:
        selection = plan(args)
        suite = selection["suite"]
        cases = [case for case in evaluate.catalog() if suite is None or case.suite == suite]
        if not cases:
            parser.error(f"Unknown suite: {suite}")
        if selection.get("case") is not None:
            cases = [case for case in cases if case.name == selection["case"]]
            if len(cases) != 1:
                parser.error(f"Unknown case in {suite}: {selection['case']}")
        if args.collect:
            root = args.collect
        else:
            models, efforts = selection["models"], selection["efforts"]
            count = len(list(evaluate.trials(cases))) * len(models) * len(efforts)
            print(f"{count} attempts · {', '.join(sorted({case.suite for case in cases}))}")
            if selection.get("case"):
                print(f"Case · {selection['case']}")
            print(f"OpenAI · {selection['prices']['basis']}")
            for tier, model in models.items():
                note = "" if model in selection["prices"]["rates"] else " · unpriced"
                print(f"{tier} · {model} · {', '.join(efforts)}{note}")
            if args.plan:
                return 0
            root = Path(tempfile.mkdtemp(prefix="decision-matrix-")).resolve()
            print(f"Raw runs: {root}", flush=True)
            (root / "matrix.json").write_text(json.dumps(selection, indent=2) + "\n")
        first, groups, receipts = compare(root, selection, cases, args.live)
        markdown = report(first, groups, selection)
        if args.live:
            selection["batch_sha256"] = receipts
            (root / "matrix.json").write_text(json.dumps(selection, indent=2) + "\n")
            (root / "summary.md").write_text(markdown)
            print(f"Report: {root / 'summary.md'}")
        else:
            print(markdown, end="")
        return 0
    except (OSError, KeyError, TypeError, ValueError, InvalidOperation, subprocess.SubprocessError) as error:
        print(f"Decision matrix stopped: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
