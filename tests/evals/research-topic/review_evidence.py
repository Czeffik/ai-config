"""Show local, run-scoped evidence to the reviewer without changing session state."""

import json
import re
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


def source_observation(command, output, records):
    """Names alone prove discovery. Match unique returned passages to establish reads."""
    matches = {name: [line for line in lines if line in output] for name, lines in records.items()}
    sources = [name for name, lines in matches.items()
               if any(sum(line in record for record in records.values()) == 1 for line in lines)]
    if sources:
        return {"command": command[:500], "sources": sources,
                "tool_result_contains": [line for name in sources for line in matches[name]]}
    if records and re.search(r"\b(ls|find|rg|glob|listdir)\b", command, re.I):
        if all(re.search(rf"(?<![\w.-]){re.escape(name)}(?![\w.-])", output) for name in records):
            return {"command": command[:500], "source_listing": sorted(records)}
    return None


def review_observation(data, role, commands, records):
    kind = data["type"]
    if kind == "function_call" and data.get("name") == "spawn_agent":
        args = json.loads(data["arguments"])
        spawn = {key: args[key] for key in ("task_name", "fork_turns", "model", "reasoning_effort")
                 if key in args}
        if isinstance(args.get("message"), str) and not args["message"].startswith("gAAAA"):
            spawn["assignment_excerpt"] = args["message"][:2400]
        return {"spawn": spawn}
    if kind in ("function_call", "custom_tool_call"):
        field = "arguments" if kind == "function_call" else "input"
        commands[data["call_id"]] = data.get(field, "")
    elif kind in ("custom_tool_call_output", "function_call_output"):
        output = visible_text(data.get("output", ""))
        command = commands.get(data["call_id"])
        if command is not None:
            return source_observation(command, output, records)
    elif kind == "agent_message":
        return agent_message(data)
    elif kind == "message" and data.get("role") == "assistant" and data.get("phase") == "final_answer":
        return {"final_answer": visible_text(data["content"])[:1700] if role else True}
    return None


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
    root = next((ev["thread_id"] for ev in trace_events(directory / "trace.jsonl")
                 if ev.get("type") == "thread.started"), None)
    if root is None:
        raise ValueError("No root thread in the trace")
    project = directory / "project"
    records = {p.name: p.read_text().splitlines() for p in sorted((project / "sources").glob("*.txt"))}
    skill = project / "skills/research-topic/SKILL.md"
    body = skill.read_text().split("---\n", 2)[-1].strip() if skill.is_file() else ""
    database = default_database().resolve().as_uri() + "?mode=ro"
    with closing(sqlite3.connect(database, uri=True)) as conn:
        rows = list(conn.execute(THREADS, (root,)))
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
    if metadata.get("client_kind", "codex") != "codex":
        report["evidence_location"] = "Inspect this client's trace.jsonl and linked sessions for role and source evidence."
        return report
    try:
        report["actors"] = codex_actors(directory)
    except (OSError, ValueError, KeyError, sqlite3.Error) as error:
        report["evidence_error"] = str(error)
    return report
