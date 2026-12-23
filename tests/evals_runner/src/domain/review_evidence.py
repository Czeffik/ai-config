"""Analyze recorded reviewer events."""

import json

from domain.source_evidence import source_observation, visible_text


def agent_message(data):
    content = data["content"]
    entry = {"from": data.get("author"), "to": data.get("recipient"),
             "message": visible_text(content)[:1600]}
    if isinstance(content, list) and any(isinstance(part, dict) and part.get("type") == "encrypted_content"
                                         for part in content):
        entry["contains_encrypted_content"] = True
    return entry


def review_observation(data, role, commands, records):
    kind = data["type"]
    if kind == "function_call" and data.get("name") == "spawn_agent":
        args = json.loads(data["arguments"])
        spawn = {key: args[key] for key in ("task_name", "fork_turns", "model", "reasoning_effort")
                 if key in args}
        if isinstance(args.get("message"), str) and not args["message"].startswith("gAAAA"):
            spawn["assignment_excerpt"] = args["message"][:2400]
        return {"spawn": spawn, "call_id": data.get("call_id")}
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
