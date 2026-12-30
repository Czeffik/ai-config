"""Validate and preview a matched Wallet experiment without starting any client."""

import argparse
import json
from pathlib import Path

from domain.parsing import parse_answer
from infrastructure.experiment_plan import preview


def main(argv):
    parser = argparse.ArgumentParser(prog="evaluate.py experiment", description=__doc__, allow_abbrev=False)
    actions = parser.add_subparsers(dest="action", required=True)
    plan = actions.add_parser("preview", allow_abbrev=False)
    plan.add_argument("config", type=Path)
    args = parser.parse_args(argv)
    print(json.dumps(preview(parse_answer(args.config.read_text())), indent=2, allow_nan=False))
    return 0
