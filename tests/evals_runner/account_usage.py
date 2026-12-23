"""Export per-thread USD estimates for completed local Codex CLI benchmark runs."""

import argparse
import csv
import json
import os
import sqlite3
import sys
from collections import Counter
from contextlib import closing
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import NamedTuple

# Standard short-context USD per million uncached input, cached input, and output
# tokens. https://developers.openai.com/api/docs/pricing
# The 2026-11-29 snapshot is extended with GPT-6.3 Astra on 2026-12-13.
RATES = {
    "gpt-6.3-astra": ("8", "0.40", "40"),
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
SELECT tree.id, agent_path, model, reasoning_effort, rollout_path, model_provider
FROM tree LEFT JOIN threads ON tree.id = threads.id ORDER BY created_at_ms, tree.id
"""
FIELDS = ("case", "recommendation", "start_model", "role", "actual_model", "effort",
          "responses", "uncached_input", "cached_input", "output", "usd")


def default_database():
    home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
    return home / "state_5.sqlite"


def verify_child_receipt(payload, launches, known_roles):
    if payload.get("name") == "spawn_agent":
        launches.add(payload["call_id"])
    elif payload.get("type") == "function_call_output" and payload.get("call_id") in launches:
        output = payload["output"]
        if isinstance(output, str) and output.startswith("{"):
            child = json.loads(output).get("task_name")
            if child and child not in known_roles:
                raise ValueError("A launched child is missing from the session database")


def verified_usage(payload, root, model, contexts, seen):
    response_id = payload["response_id"]
    if payload["session_id"] != root or not response_id or response_id in seen:
        raise ValueError("Unexpected session or duplicate response ID")
    if contexts.get(payload["turn_id"]) != model:
        raise ValueError("Cannot price this thread at a single verified model rate")
    usage = payload["usage"]
    if not 0 <= usage["cached_input_tokens"] <= usage["input_tokens"] <= 100_000:
        raise ValueError("Outside the short-input range supported by this benchmark")
    if usage["cache_write_input_tokens"] or usage["output_tokens"] < 0:
        raise ValueError("Unsupported cache-write usage or negative output")
    seen.add(response_id)
    return usage


def count_responses(path, thread_id, root, model, seen, known_roles):
    totals = Counter()
    contexts = {}
    launches = set()
    last = None
    count = 0
    with Path(path).open() as log:
        for line in log:
            event = json.loads(line)
            payload = event["payload"]
            if event["type"] == "response_item":
                verify_child_receipt(payload, launches, known_roles)
            elif event["type"] == "turn_context":
                contexts[payload["turn_id"]] = payload["model"]
            elif event["type"] == "token_usage_record" and payload["thread_id"] == thread_id:
                totals.update(verified_usage(payload, root, model, contexts, seen))
                last = payload["thread_token_usage"]
                count += 1
    if last is None or dict(totals) != last:
        raise ValueError(f"Per-response counters do not reconcile for {thread_id}")
    return count, totals


TOKEN_TYPES = ("uncached_input", "cached_input", "output")
STANDARD_PRICES = {
    "openai": {
        "basis": "OpenAI Standard short-context API equivalent, 2026-11-29 (GPT-6.3 Astra 2026-12-13)",
        "rates": {model: dict(zip(TOKEN_TYPES, values)) for model, values in RATES.items()},
        "as_of": "2026-12-13",
        "effective_dates": {model: "2026-12-13" if model == "gpt-6.3-astra" else "2026-11-29" for model in RATES},
    }
}


def cost_usd(tokens, rates):
    prices = [Decimal(str(rates[key])) for key in TOKEN_TYPES]
    if any(not rate.is_finite() or rate < 0 for rate in prices):
        raise ValueError("Token prices must be finite and nonnegative")
    return format(sum(rate * tokens[key] for key, rate in zip(TOKEN_TYPES, prices)) / 1_000_000, "f")


class Thread(NamedTuple):
    thread_id: str
    role: str
    model: str
    effort: str
    rollout: str
    provider: str

    def identity(self):
        return {"role": self.role or "root", "actual_model": self.model, "effort": self.effort,
                "actual_provider": self.provider, "usd": None}


def read_team(database_path, root):
    uri = Path(database_path).resolve().as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        return [Thread(*row) for row in db.execute(THREADS, (root,))]


def completed_trace_usage(events, threads):
    if events[-1].get("type") != "turn.completed":
        raise ValueError("Missing final Codex usage record")
    known = {thread.thread_id for thread in threads}
    for event in events:
        receivers = event.get("item", {}).get("receiver_thread_ids", [])
        if set(receivers) - known:
            raise ValueError("A child in the trace is missing from the session database")
    return events[-1]["usage"]


def measure_team(result, events, threads, provider, rate_card):
    root = events[0]["thread_id"]
    root_usage = completed_trace_usage(events, threads)
    seen = set()
    known_roles = {thread.role for thread in threads}
    for thread, row in zip(threads, result["roles"]):
        if not thread.rollout or not thread.model:
            raise ValueError("Missing Codex rollout or effective model")
        count, usage = count_responses(thread.rollout, thread.thread_id, root, thread.model, seen, known_roles)
        if thread.thread_id == root and any(usage[k] != v for k, v in root_usage.items()):
            raise ValueError("Root counters do not match the CLI trace")
        row.update(responses=count, uncached_input=usage["input_tokens"] - usage["cached_input_tokens"],
                   cached_input=usage["cached_input_tokens"], output=usage["output_tokens"])
        rates = rate_card.get("rates", {}).get(thread.model)
        if rates is not None and thread.provider == provider and result["price_basis"]:
            row["usd"] = cost_usd(row, rates)
            result["rates_usd_per_million"][thread.model] = rates
    if not threads or any(row["usd"] is None for row in result["roles"]):
        raise ValueError("A role lacks an applicable provider/model rate or a price basis")
    result["cost_usd"] = format(sum(Decimal(row["usd"]) for row in result["roles"]), "f")


def summarize(directory, database_path=None, rates_file=None):
    """Price reconciled usage, retaining observed role identities when a price is unknown."""
    result = {"cost_usd": None, "roles": [], "accounting_error": None,
              "price_basis": None, "rates_usd_per_million": {}}
    try:
        directory = Path(directory)
        provider = json.loads((directory / "run.json").read_text()).get("provider", "openai")
        prices = json.loads(Path(rates_file).read_text()) if rates_file else STANDARD_PRICES
        rate_card = prices.get(provider, {})
        result["price_basis"] = rate_card.get("basis")
        events = [json.loads(line) for line in (directory / "trace.jsonl").read_text().splitlines()]
        if not events or events[0].get("type") != "thread.started":
            raise ValueError("Missing Codex root thread")
        threads = read_team(database_path or default_database(), events[0]["thread_id"])
        result["roles"] = [thread.identity() for thread in threads]
        measure_team(result, events, threads, provider, rate_card)
    except (OSError, sqlite3.Error, KeyError, ValueError, TypeError, InvalidOperation) as exc:
        result["accounting_error"] = exc.strerror if isinstance(exc, OSError) else str(exc)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runs", type=Path, nargs="+")
    parser.add_argument("--database", type=Path, default=default_database())
    args = parser.parse_args()
    rows = []
    for directory in args.runs:
        meta = json.loads((directory / "run.json").read_text())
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
