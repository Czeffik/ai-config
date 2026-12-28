"""Offline-only companion to the original Shuttle and decision evaluators."""
import argparse
import csv
import json
import sys
from pathlib import Path

from domain.parsing import parse_answer
from infrastructure.shuttle_export import client_export
from infrastructure.shuttle_pairs import audit, collect, history, prepare, preview, scenarios


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("preview")
    commands.add_parser("scenarios")
    previous = commands.add_parser("history")
    previous.add_argument("--csv", action="store_true")
    previous.add_argument("--snapshot", type=Path, help="Validated latest.json instead of the frozen edition")
    commands.add_parser("audit").add_argument("directory", type=Path)
    commands.add_parser("extract").add_argument("ledger", type=Path)
    stage = commands.add_parser("prepare")
    stage.add_argument("directory", type=Path)
    stage.add_argument("build", type=Path)
    stage.add_argument("--register", action="store_true", help="Create disposable local planning stores")
    replay = commands.add_parser("collect")
    replay.add_argument("directory", type=Path)
    replay.add_argument("--recheck", action="store_true", help="Replay submitted commits in local Docker")
    args = parser.parse_args()
    if args.command == "prepare":
        result = prepare(args.directory.resolve(), args.build.resolve(), args.register)
    elif args.command == "extract":
        ledger = parse_answer(args.ledger.read_text())
        cell = args.ledger.with_suffix("")
        result = client_export(cell / "codex-home", sorted((cell / "traces").glob("*.jsonl")),
                               ledger["inventory"], ledger["binding"])
    elif args.command == "scenarios":
        result = scenarios()
    elif args.command == "audit":
        result = audit(args.directory.resolve())
    elif args.command == "collect":
        result = collect(args.directory.resolve(), args.recheck)
    elif args.command == "history":
        result = history(args.snapshot)
        if args.csv:
            rows = result["observations"]
            if rows:
                writer = csv.DictWriter(sys.stdout, fieldnames=rows[0], lineterminator="\n")
                writer.writeheader()
                for row in rows:
                    writer.writerow(dict(row, team=json.dumps(row["team"])))
            return
    else:
        result = preview()
    print(json.dumps(result, default=str, indent=2))


if __name__ == "__main__":
    main()
