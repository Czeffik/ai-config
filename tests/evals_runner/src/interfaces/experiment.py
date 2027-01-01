"""Inspect a matched experiment, run it privately, or replay a report offline."""

import argparse
from datetime import date
from pathlib import Path
import select
import sys
import time
import unicodedata

from domain.parsing import parse_answer
from domain.trials import digest
from infrastructure.experiment_plan import preview
from infrastructure.experiment_run import run
from infrastructure.experiment_store import atomic, collect, encode
from infrastructure.wallet_recipe import prepare_wallet
from interfaces.experiment_markdown import render
from interfaces.wallet_draft import draft


def terminal_text(plan):
    return "".join(char if char in "\n\t" or not unicodedata.category(char).startswith("C")
                   else ascii(char)[1:-1] for char in plan)


def approve(plan, review, deadline):
    reference = digest(plan)
    print("\nPlanning handoff\n", terminal_text(plan), file=sys.stderr)
    print("\nIndependent review\n", terminal_text(review), file=sys.stderr)
    print(f"\nAfter verifying passing independent review and no open blockers, authorize this exact plan "
          f"by entering reviewed {reference}\nOtherwise press Enter to stop.", file=sys.stderr, flush=True)
    ready = select.select([sys.stdin], [], [], max(0, deadline - time.monotonic()))[0]
    accepted = bool(ready and sys.stdin.readline().strip() == f"reviewed {reference}")
    return {"handoff_sha256": reference, "approved": accepted}


def respond(ref, questions, deadline):
    print("\nWallet planning questions\n", terminal_text(encode(questions)), file=sys.stderr)
    print("Answer only if the entire set requires a business decision within the agreed scope. "
          "For missing evidence, technical choices or unresolved guidance press Enter to stop. "
          "Exclude secrets. Supply one JSON line with the exact ref, answer and source.\n"
          f'{{"ref":"{ref}","kind":"business","answer":"","source":""}}', file=sys.stderr, flush=True)
    ready = select.select([sys.stdin], [], [], max(0, deadline - time.monotonic()))[0]
    if ready:
        try:
            return parse_answer(sys.stdin.readline(8192))
        except ValueError:
            return None
    return None


def main(argv):
    parser = argparse.ArgumentParser(prog="evaluate.py experiment", description=__doc__, allow_abbrev=False)
    actions = parser.add_subparsers(dest="action", required=True)
    prepare = actions.add_parser("prepare", allow_abbrev=False, help="Prepare both Wallet comparison blocks")
    prepare.add_argument("directory", type=Path, help="New private directory outside Git checkouts")
    prepare.add_argument("--rounds", type=int, default=1, help="Original attempts per arm in both blocks (default 1)")
    publication = actions.add_parser("draft", allow_abbrev=False, help="Draft the public Wallet report privately")
    publication.add_argument("workflows", type=Path, help="Collected live workflow directory")
    publication.add_argument("models", type=Path, help="Collected live model directory")
    publication.add_argument("directory", type=Path, help="New private output directory outside Git")
    publication.add_argument("--remaining", type=Path, help="Separate initial launches for undispatched workflows")
    publication.add_argument("--date", type=date.fromisoformat, required=True, help="Measurement date in UTC")
    plan = actions.add_parser("preview", allow_abbrev=False)
    plan.add_argument("config", type=Path)
    execute = actions.add_parser("run", allow_abbrev=False)
    execute.add_argument("config", type=Path)
    execute.add_argument("directory", type=Path)
    mode = execute.add_mutually_exclusive_group(required=True)
    mode.add_argument("--offline", action="store_true", help="Use local protocol fixtures only")
    mode.add_argument("--live", action="store_true", help="Authorize actual model usage for this invocation")
    execute.add_argument("--expect", metavar="PLAN_SHA256")
    execute.add_argument("--operator", help="Attest to the named responder controlling the live terminal")
    execute.add_argument("--isolated-host", action="store_true", help="Attest to a trusted disposable host")
    replay = actions.add_parser("collect", allow_abbrev=False)
    replay.add_argument("directory", type=Path)
    replay.add_argument("--regrade", action="store_true", help="Repeat the frozen local Java checks")
    args = parser.parse_args(argv)
    if args.action == "draft":
        draft(args)
        return 0
    if args.action == "prepare":
        print(encode(prepare_wallet(args.directory, args.rounds)), end="")
        return 0
    if args.action == "preview":
        print(encode(preview(parse_answer(args.config.read_text()))), end="")
        return 0
    if args.action == "run":
        if args.offline and args.isolated_host:
            parser.error("--isolated-host is a live-only attestation")
        run(parse_answer(args.config.read_text()), args.directory, live=args.live, expected=args.expect,
            isolated_host=args.isolated_host, interactive=sys.stdin.isatty(), approve=approve,
            operator=args.operator, respond=respond)
    result = collect(args.directory, args.action == "collect" and args.regrade)
    output = encode(result)
    atomic(args.directory / "report.json", output)
    atomic(args.directory / "report.md", render(result))
    print(output, end="")
    incomplete = any(row["uncertain"] or (row["capture"]["state"] == "delivered"
                     and (row["product"] is None or row["product"]["incomplete"])) for row in result["attempts"])
    return 2 if incomplete else 0
