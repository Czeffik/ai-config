"""Export per-thread USD estimates for completed local Codex CLI benchmark runs."""

import argparse
import csv
import json
import os
import sqlite3
import sys
from collections import Counter
from decimal import Decimal
from pathlib import Path

# Standard short-context USD per million uncached input, cached input, and output
# tokens. Snapshot for 2026-11-29: https://developers.openai.com/api/docs/pricing
RATES = {
    "gpt-6.2-astra": ("8", "0.40", "40"),
    "gpt-6.2-sol": ("2", "0.10", "10"),
    "gpt-6-astra": ("10", "1", "50"),
    "gpt-6.1-terra": ("1", "0.05", "5"),
    "gpt-6-luna": ("0.10", "0.01", "0.50"),
}
THREADS = """
WITH RECURSIVE tree(id) AS (
    SELECT ? UNION
    SELECT child_thread_id FROM thread_spawn_edges JOIN tree ON parent_thread_id = tree.id
)
SELECT tree.id, agent_path, model, reasoning_effort, rollout_path
FROM tree LEFT JOIN threads ON tree.id = threads.id ORDER BY created_at_ms, tree.id
"""


def count_responses(path, thread_id, root, model, seen):
    totals = Counter()
    contexts = {}
    last = None
    count = 0
    with Path(path).open() as log:
        for line in log:
            event = json.loads(line)
            payload = event["payload"]
            if event["type"] == "turn_context":
                contexts[payload["turn_id"]] = payload["model"]
            if event["type"] != "token_usage_record" or payload["thread_id"] != thread_id:
                continue
            response = payload["response_id"]
            if payload["session_id"] != root or not response or response in seen:
                raise ValueError("Unexpected session or duplicate response ID")
            if contexts.get(payload["turn_id"]) != model:
                raise ValueError("Cannot price this thread at a single verified model rate")
            seen.add(response)
            usage = payload["usage"]
            if not 0 <= usage["cached_input_tokens"] <= usage["input_tokens"] <= 100_000:
                raise ValueError("Outside the short-input range supported by this benchmark")
            if usage["cache_write_input_tokens"] or usage["output_tokens"] < 0:
                raise ValueError("Unsupported cache-write usage or negative output")
            totals.update(usage)
            last = payload["thread_token_usage"]
            count += 1
    if last is None or dict(totals) != last:
        raise ValueError(f"Per-response counters do not reconcile for {thread_id}")
    return count, totals


def measure(directory, database):
    meta = json.loads((directory / "run.json").read_text())
    events = [json.loads(line) for line in (directory / "trace.jsonl").read_text().splitlines()]
    if meta["exit_code"] or events[-1]["type"] != "turn.completed":
        raise ValueError(f"Incomplete run in {directory}")
    root = events[0]["thread_id"]
    seen = set()
    for thread, role, model, effort, path in database.execute(THREADS, (root,)):
        count, usage = count_responses(path, thread, root, model, seen)
        if thread == root:
            root_usage = events[-1]["usage"]
            if any(usage[key] != value for key, value in root_usage.items()):
                raise ValueError("Root counters do not match the CLI trace")
        tokens = (usage["input_tokens"] - usage["cached_input_tokens"],
                  usage["cached_input_tokens"], usage["output_tokens"])
        cost = sum(Decimal(rate) * n for rate, n in zip(RATES[model], tokens)) / 1_000_000
        yield (meta["case"], meta.get("recommendation") or "", meta["requested_model"],
               role or "root", model, effort, count, *tokens, format(cost, "f"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runs", type=Path, nargs="+")
    home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
    parser.add_argument("--database", type=Path, default=home / "state_5.sqlite")
    args = parser.parse_args()
    db = sqlite3.connect(args.database.resolve().as_uri() + "?mode=ro", uri=True)
    rows = [row for directory in args.runs for row in measure(directory, db)]
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(("case", "recommendation", "start_model", "role", "actual_model", "effort",
                     "responses", "uncached_input", "cached_input", "output", "usd"))
    writer.writerows(rows)
