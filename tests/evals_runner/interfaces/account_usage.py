"""Export per-thread USD estimates for completed local Codex CLI benchmark runs."""

import argparse
import csv
from pathlib import Path
import sys

from infrastructure.account_usage import FIELDS, default_database, run_metadata, summarize


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runs", type=Path, nargs="+")
    parser.add_argument("--database", type=Path, default=default_database())
    args = parser.parse_args()
    rows = []
    for directory in args.runs:
        meta = run_metadata(directory)
        accounting = summarize(directory, args.database)
        if accounting["accounting_error"]:
            parser.exit(1, f"Accounting unavailable for {directory}: {accounting['accounting_error']}\n")
        for role in accounting["roles"]:
            row = dict(role, case=meta["case"], recommendation=meta.get("recommendation"),
                       start_model=meta["requested_model"])
            rows.append([row[key] for key in FIELDS])
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(FIELDS)
    writer.writerows(rows)
