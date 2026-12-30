"""Compare offline execution fixtures for the Java Wallet case."""

import argparse
import json
from pathlib import Path

from domain.parsing import parse_answer
from infrastructure.wallet_comparison import IMAGE, compare


def main(argv):
    parser = argparse.ArgumentParser(prog="evaluate.py compare", description=__doc__, allow_abbrev=False)
    parser.add_argument("--plan", action="store_true", help="Print or validate the JSON plan without Docker")
    parser.add_argument("--config", type=Path, help="An exported plan with the desired scripted attempts")
    parser.add_argument("--image", default=IMAGE, help="Pinned local JDK image ID (sha256:...)")
    args = parser.parse_args(argv)
    config = parse_answer(args.config.read_text()) if args.config else None
    report = compare(args.image, config, plan_only=args.plan)
    print(json.dumps(report, indent=2, allow_nan=False))
    return 2 if not args.plan and report["totals"]["incomplete_grades"] else 0
