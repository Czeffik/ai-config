"""Reconcile Codex session and linked child usage with local traces."""

import json
import sqlite3
from collections import Counter
from contextlib import closing
from pathlib import Path
from typing import NamedTuple

THREADS = """
WITH RECURSIVE tree(id) AS (
    SELECT ? UNION
    SELECT child_thread_id FROM thread_spawn_edges JOIN tree ON parent_thread_id = tree.id
)
SELECT tree.id, agent_path, model, reasoning_effort, rollout_path, model_provider
FROM tree LEFT JOIN threads ON tree.id = threads.id ORDER BY created_at_ms, tree.id
"""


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


class Thread(NamedTuple):
    thread_id: str
    role: str
    model: str
    effort: str
    rollout: str
    provider: str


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
