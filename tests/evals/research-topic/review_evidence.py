"""Show local, run-scoped evidence to the reviewer without changing session state."""

import json
import sqlite3
from contextlib import closing
from pathlib import Path

from account_usage import THREADS, default_database
from clients import trace_events


def visible_text(content):
    if isinstance(content, str):
        return content
    return "\n".join(part["text"] for part in content
                     if isinstance(part, dict) and isinstance(part.get("text"), str))


def agent_message(data):
    content = data["content"]
    entry = {"from": data.get("author"), "to": data.get("recipient"),
             "message": visible_text(content)[:1600]}
    if isinstance(content, list) and any(isinstance(part, dict) and part.get("type") == "encrypted_content"
                                         for part in content):
        entry["contains_encrypted_content"] = True
    return entry


def review_observation(data, role, commands, passages):
    kind = data["type"]
    if kind == "function_call" and data.get("name") == "spawn_agent":
        args = json.loads(data["arguments"])
        spawn = {key: args[key] for key in ("task_name", "fork_turns", "model", "reasoning_effort")
                 if key in args}
        if isinstance(args.get("message"), str):
            spawn["assignment_excerpt"] = args["message"][:2400]
        return {"spawn": spawn}
    if kind in ("function_call", "custom_tool_call"):
        field = "arguments" if kind == "function_call" else "input"
        commands[data["call_id"]] = data.get(field, "")
    elif kind in ("custom_tool_call_output", "function_call_output"):
        output = visible_text(data.get("output", ""))
        excerpts = [passage for passage in passages if passage in output]
        if excerpts:
            return {"command": commands.get(data["call_id"], "")[:500], "tool_result_contains": excerpts}
    elif kind == "agent_message":
        return agent_message(data)
    elif kind == "message" and data.get("role") == "assistant" and data.get("phase") == "final_answer":
        return {"final_answer": visible_text(data["content"])[:1700] if role else True}
    return None


def summarize_thread(path, role, passages):
    timeline = []
    commands = {}
    with Path(path).open() as log:
        for line in log:
            event = json.loads(line)
            if event["type"] == "response_item":
                observation = review_observation(event["payload"], role, commands, passages)
                if observation is not None:
                    timeline.append({"time": event["timestamp"], **observation})
    return timeline


def codex_actors(directory):
    root = next((ev["thread_id"] for ev in trace_events(directory / "trace.jsonl")
                 if ev.get("type") == "thread.started"), None)
    if root is None:
        raise ValueError("No root thread in the trace")
    passages = [line for source in sorted((directory / "project/sources").glob("*.txt"))
                for line in source.read_text().splitlines() if line.strip()]
    database = default_database().resolve().as_uri() + "?mode=ro"
    with closing(sqlite3.connect(database, uri=True)) as conn:
        rows = list(conn.execute(THREADS, (root,)))
    actors = []
    for _, role, model, effort, path, provider in rows:
        if not path:
            raise ValueError("Missing linked session")
        actors.append({"role": role or "root", "provider": provider, "model": model, "effort": effort,
                       "events": summarize_thread(path, role, passages)})
    return actors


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
        report["actors"] = codex_actors(directory)
    except (OSError, ValueError, KeyError, sqlite3.Error) as error:
        report["evidence_error"] = str(error)
    return report
