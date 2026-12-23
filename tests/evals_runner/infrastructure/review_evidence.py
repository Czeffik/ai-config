"""Show local, run-scoped evidence to the reviewer without changing session state."""

import json
import sqlite3
from contextlib import closing
from pathlib import Path

from infrastructure.account_usage import THREADS, default_database
from infrastructure.claude_evidence import claude_actors
from domain.review_evidence import review_observation
from infrastructure.source_evidence import fixture_evidence
from domain.source_evidence import visible_text


def summarize_thread(path, role, records, skill_body=""):
    timeline = []
    commands = {}
    loaded = used_tools = False
    with Path(path).open() as log:
        for line in log:
            event = json.loads(line)
            if event["type"] == "response_item":
                data = event["payload"]
                kind = data["type"]
                if kind in ("function_call", "custom_tool_call"):
                    used_tools = True
                if skill_body and not loaded:
                    if kind == "message" and data.get("role") == "user":
                        loaded = skill_body in visible_text(data["content"])
                    elif kind in ("function_call_output", "custom_tool_call_output"):
                        loaded = skill_body in visible_text(data.get("output", ""))
                observation = review_observation(data, role, commands, records)
                if observation is not None:
                    timeline.append({"time": event["timestamp"], **observation})
    return {"events": timeline, "skill_loaded": loaded, "used_tools": used_tools}


def codex_actors(directory):
    with (directory / "trace.jsonl").open() as stream:
        events = [json.loads(line) for line in stream]
    if not all(isinstance(event, dict) and event.get("type") for event in events):
        raise ValueError("Invalid Codex event stream")
    if not events or events[0].get("type") != "thread.started" or events[-1].get("type") != "turn.completed":
        raise ValueError("Missing complete Codex turn")
    root = events[0]["thread_id"]
    records, body = fixture_evidence(directory)
    database = default_database().resolve().as_uri() + "?mode=ro"
    with closing(sqlite3.connect(database, uri=True)) as conn:
        rows = list(conn.execute(THREADS, (root,)))
    linked = {row[0] for row in rows}
    if any(set(event.get("item", {}).get("receiver_thread_ids", [])) - linked for event in events):
        raise ValueError("A launched participant is missing from the recorded sessions")
    actors = []
    for _, role, model, effort, path, provider in rows:
        if not path:
            raise ValueError("Missing linked session")
        actors.append({"role": role or "root", "provider": provider, "model": model, "effort": effort,
                       **summarize_thread(path, role, records, body)})
    return actors


def evidence(directory, metadata):
    answer = directory / "answer.txt"
    report = {"run": directory.name, "case": metadata["case"],
              "model": metadata["requested_model"], "effort": metadata.get("requested_effort"),
              "recommendation": metadata.get("recommendation"),
              "answer": answer.read_text() if answer.exists() else None}
    try:
        if metadata.get("client_kind", "codex") == "codex":
            report["actors"] = codex_actors(directory)
        elif metadata.get("client_kind") == "claude":
            report["actors"] = claude_actors(directory, metadata)
        else:
            report["evidence_error"] = "Unsupported client trace."
    except (OSError, ValueError, KeyError, TypeError, sqlite3.Error) as error:
        report["evidence_error"] = str(error)
    return report
