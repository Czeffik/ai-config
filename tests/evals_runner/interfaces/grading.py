"""Grade saved research evidence locally and accept assessments of unresolved checks."""

import argparse
import json
from pathlib import Path

from infrastructure.grading import grading_output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directories", nargs="+", type=Path, metavar="RUN")
    options = parser.add_mutually_exclusive_group()
    options.add_argument("--template", action="store_true", help="Print an assessment.json template for one run")
    options.add_argument("--evidence", action="store_true", help="Print local evidence for independent review")
    args = parser.parse_args()
    if args.template and len(args.directories) != 1:
        parser.error("--template accepts exactly one run")
    results = [grading_output(directory, args.template, args.evidence) for directory in args.directories]
    print(json.dumps(results[0] if len(results) == 1 else results, indent=2, ensure_ascii=False))
