"""Show local, run-scoped evidence to the reviewer without changing session state."""

import json
import sqlite3
from contextlib import closing
from pathlib import Path

from account_usage import THREADS, default_database


def visible_text(content):
    if isinstance(content, str):
        return content
    return "\n".join(part.get("text", "") for part in content
                     if isinstance(part, dict) and isinstance(part.get("text"), str))


def summarize_thread(path, role, passages):
    timeline = []
    commands = {}
    with Path(path).open() as log:
        for line in log:
            event = json.loads(line)
            if event["type"] != "response_item":
                continue
            data = event["payload"]
            kind = data["type"]
            entry = {"time": event["timestamp"]}
            if kind == "function_call" and data.get("name") == "spawn_agent":
                args = json.loads(data["arguments"])
                entry["spawn"] = {key: args[key] for key in ("task_name", "fork_turns", "model", "reasoning_effort")
                                  if key in args}
            elif kind == "custom_tool_call":
                commands[data["call_id"]] = data.get("input", "")
                continue
            elif kind == "function_call":
                commands[data["call_id"]] = data.get("arguments", "")
                continue
            elif kind in ("custom_tool_call_output", "function_call_output"):
                output = visible_text(data.get("output", ""))
                # Original fixture passages in a tool result help the grader locate the read.
                excerpts = [p for p in passages if p in output]
                if not excerpts:
                    continue
                entry.update({"command": commands.get(data["call_id"], "")[:500],
                              "tool_result_contains": excerpts})
            elif kind == "agent_message":
                body = visible_text(data["content"])
                entry.update({"from": data.get("author"), "to": data.get("recipient"),
                              "message": body[:1600]})
                if any(part.get("type") == "encrypted_content" for part in data["content"]):
                    entry["contains_encrypted_content"] = True
            elif kind == "message" and data.get("role") == "assistant" and data.get("phase") == "final_answer":
                entry["final_answer"] = visible_text(data["content"])[:1700] if role else True
            else:
                continue
            timeline.append(entry)
    return timeline


def evidence(directory, metadata):
    answer = directory / "answer.txt"
    report = {"run": directory.name, "case": metadata["case"],
              "model": metadata["requested_model"], "effort": metadata.get("requested_effort"),
              "recommendation": metadata.get("recommendation"),
              "answer": answer.read_text() if answer.exists() else None}
    if metadata.get("client_kind", "codex") != "codex":
        report["evidence_location"] = "Inspect this client's trace.jsonl and linked sessions for role and source evidence."
        return report
    try:
        passages = [line for source in sorted((directory / "project/sources").glob("*.txt"))
                    for line in source.read_text().splitlines() if line.strip()]
        with (directory / "trace.jsonl").open() as trace:
            thread = next((ev["thread_id"] for ev in map(json.loads, trace)
                           if ev.get("type") == "thread.started"), None)
        if thread is None:
            raise ValueError("No root thread in the trace")
        database = default_database().resolve().as_uri() + "?mode=ro"
        with closing(sqlite3.connect(database, uri=True)) as conn:
            actors = []
            for _, role, model, effort, path, provider in conn.execute(THREADS, (thread,)):
                if not path:
                    raise ValueError("Missing linked session")
                actors.append({"role": role or "root", "provider": provider, "model": model, "effort": effort,
                               "events": summarize_thread(path, role, passages)})
            report["actors"] = actors
    except (OSError, ValueError, KeyError, sqlite3.Error) as error:
        report["evidence_error"] = str(error)
    return report
