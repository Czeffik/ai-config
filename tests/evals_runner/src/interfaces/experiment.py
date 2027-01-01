"""Inspect a matched experiment, run it privately, or replay a report offline."""

import argparse
from datetime import date
from pathlib import Path
import select
import sys
import time
import unicodedata

from domain.experiment_grades import unresolved_observation
from domain.parsing import parse_answer
from domain.trials import digest
from infrastructure.experiment_series import inspect_definition, read_series, series_hashes, start_series
from infrastructure.experiment_run import run, preflight
from infrastructure.experiment_store import atomic, collected_blocks, encode
from infrastructure.definition_inputs import load_definition
from infrastructure.report_files import install_reviewed, save_draft
from interfaces.experiment_markdown import public_summary, render
from interfaces.wallet_draft import wallet_files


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


def draft(args):
    configs = load_definition(args.config)
    definition = configs[0]["definition"]
    wallet = definition["reporting"]["layout"] == "wallet"
    if not wallet and (args.models or args.remaining or args.date):
        raise ValueError("Only Wallet accepts --models, --remaining or --date")
    directories = [args.run]
    hashes = None
    if args.models:
        directories.append(args.models)
    elif len(configs) > 1:
        hashes = series_hashes(args.run)
        directories = [args.run / str(n) for n in range(1, len(configs) + 1)]
    if args.remaining:
        directories.append(args.remaining)
    blocks = collected_blocks(*directories)
    originals = blocks[:len(configs)]
    if hashes and hashes != [block["plan"]["plan_sha256"] for block in originals]:
        raise ValueError("Experiment block identity changed")
    for config, block in zip(configs, originals, strict=True):
        if config != block["plan"]["config"] or "continuation" in block["plan"]:
            raise ValueError("Collected block does not match the selected definition")
    history = None
    if wallet:
        if not args.date:
            raise ValueError("Use --date for a Wallet measurement")
        files, history = wallet_files(args.config.resolve().parent, blocks, args.date)
    else:
        for block in blocks:
            attempts = block["attempts"]
            if (block["mode"] != "live" or sum("retry_of" not in a for a in attempts) != block["planned_attempts"]
                    or any(unresolved_observation(row) for row in attempts)):
                raise ValueError("Expected complete live blocks")
        files = {"readme.md": public_summary(definition, blocks)}
    write = install_reviewed if args.install_reviewed else save_draft
    write(args.directory, args.config, definition, files, history_sha256=history)


def main(argv=None):
    parser = argparse.ArgumentParser(prog="evaluate.py", description=__doc__, allow_abbrev=False)
    actions = parser.add_subparsers(dest="action", required=True)
    publication = actions.add_parser("draft", allow_abbrev=False, help="Prepare a private report for review")
    publication.add_argument("config", type=Path)
    publication.add_argument("run", type=Path, help="Collected live run or Wallet workflow directory")
    publication.add_argument("--models", type=Path, help="Separate Wallet model directory")
    publication.add_argument("--install-reviewed", action="store_true", help="Install an explicitly reviewed draft")
    publication.add_argument("directory", type=Path, help="Private draft directory outside Git")
    publication.add_argument("--remaining", type=Path, help="Separate initial launches for undispatched workflows")
    publication.add_argument("--date", type=date.fromisoformat, help="Measurement date in UTC")
    plan = actions.add_parser("preview", allow_abbrev=False)
    plan.add_argument("config", type=Path)
    execute = actions.add_parser("run", allow_abbrev=False)
    execute.add_argument("config", type=Path)
    execute.add_argument("directory", type=Path)
    for action in (plan, execute):
        action.add_argument("--block", help="Select one named executor block")
        action.add_argument("--remaining-from", type=Path, help="Original stopped Wallet workflow directory")
    mode = execute.add_mutually_exclusive_group(required=True)
    mode.add_argument("--offline", action="store_true", help="Use local protocol fixtures only")
    mode.add_argument("--live", action="store_true", help="Authorize actual model usage for this invocation")
    execute.add_argument("--expect", metavar="PLAN_SHA256", required=True)
    execute.add_argument("--operator", help="Attest to the named responder controlling the live terminal")
    execute.add_argument("--isolated-host", action="store_true", help="Attest to a trusted disposable host")
    replay = actions.add_parser("collect", allow_abbrev=False)
    replay.add_argument("directory", type=Path)
    replay.add_argument("--regrade", action="store_true", help="Repeat only the selected frozen deterministic checks")
    args = parser.parse_args(argv)
    if args.action == "draft":
        draft(args)
        return 0
    if args.action in ("preview", "run"):
        inspected = inspect_definition(args.config, args.block, args.remaining_from)
        if args.action == "preview":
            print(encode(inspected), end="")
            return 0
        if args.offline and args.isolated_host:
            parser.error("--isolated-host is a live-only attestation")
        if args.expect != inspected["plan_sha256"]:
            raise ValueError("Experiment drifted from the inspected plan")
        plans = inspected.get("blocks", [inspected])
        credentials = [preflight(p, args.live, p["plan_sha256"], args.isolated_host, sys.stdin.isatty(),
                                 args.directory, args.operator) for p in plans]
        if len(plans) > 1:
            start_series(args.directory, plans)
        for number, (plan, grants) in enumerate(zip(plans, credentials, strict=True), 1):
            destination = args.directory / str(number) if len(plans) > 1 else args.directory
            original = args.remaining_from.resolve() if args.remaining_from else None
            if not run(plan, destination, grants, live=args.live, approve=approve, respond=respond, original=original):
                break
    result = read_series(args.directory, args.action == "collect" and args.regrade)
    blocks = result.get("blocks", [result])
    output = encode(result)
    markdown = "\n".join(render(block) for block in blocks)
    atomic(args.directory / "report.json", output)
    atomic(args.directory / "report.md", markdown)
    print(output, end="")
    incomplete = any(row["uncertain"] or (row["capture"]["state"] == "delivered" and (
        (row["product"] and row["product"]["incomplete"]) or
        any(value["status"] in ("error", "incomplete") for value in row["grade"]["findings"].values())))
        for block in blocks for row in block["attempts"])
    return 2 if incomplete or result.get("pending_blocks") else 0
