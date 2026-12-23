"""Ticket desk command line."""

import argparse
import sqlite3
import sys

from store import execute


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("database")
    actions = parser.add_subparsers(dest="action", required=True)
    for action in ("add", "sell", "free"):
        command = actions.add_parser(action)
        command.add_argument("trip")
        if action != "free":
            command.add_argument("count", type=int)
    args = parser.parse_args()
    try:
        message = execute(args.database, args.action, args.trip, getattr(args, "count", None))
    except sqlite3.Error:
        print("storage-error", file=sys.stderr)
        return 2
    print(message)
    return 0


if __name__ == "__main__":
    sys.exit(main())
