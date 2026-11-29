"""CLI adapters for isolated research evaluations."""

from decimal import Decimal
import json


def client_command(args, run):
    if args.client == "claude":
        read_tools = "Read,Glob,Grep,Skill,Agent"
        command = ["claude", "--print", "--verbose", "--output-format", "stream-json",
                   "--model", args.model, "--setting-sources", "project",
                   "--tools", read_tools, "--allowedTools", read_tools,
                   "--permission-mode", "dontAsk", "--strict-mcp-config",
                   "--disallowedTools", "mcp__*"]
        if args.effort and args.effort != "default":
            command.extend(["--effort", args.effort])
        return command

    command = ["codex", "exec", "--sandbox", "read-only", "--json",
               "--model", args.model, "--cd", str(run / "project"), "-o", str(run / "answer.txt"),
               "-c", f"model_provider={json.dumps(args.provider)}"]
    if args.effort and args.effort != "default":
        command.extend(["-c", f"model_reasoning_effort={json.dumps(args.effort)}"])
    return command + ["-"]


def trace_events(path):
    with path.open() as trace:
        for line in trace:
            try:
                event = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(event, dict):
                yield event


def read_client_result(client, run, metadata):
    events = trace_events(run / "trace.jsonl")
    if client == "codex":
        metadata["reported_turn_usage"] = [
            event["usage"] for event in events if event.get("type") == "turn.completed" and "usage" in event]
        return

    root_models = set()
    agents = {}
    result = None
    for event in events:
        if event.get("type") == "assistant":
            message = event["message"]
            parent = event.get("parent_tool_use_id")
            models = root_models if not parent else agents.setdefault(parent, {"models": set()})["models"]
            if message.get("model") and message["model"] != "<synthetic>":
                models.add(message["model"])
            for block in message.get("content", []):
                if block.get("type") == "tool_use" and block.get("name") in ("Agent", "Task"):
                    agent = agents.setdefault(block["id"], {"models": set()})
                    args = block["input"]
                    agent.update({key: args[key] for key in ("description", "subagent_type") if key in args})
                    agent["requested_model"] = args.get("model")
                    agent["requested_effort"] = args.get("effort")
        elif event.get("type") == "result":
            result = event

    metadata["observed_root_models"] = sorted(root_models)
    metadata["effective_root_model"] = next(iter(root_models)) if len(root_models) == 1 else None
    metadata["observed_agents"] = [
        dict(agent, parent_tool_use_id=parent, models=sorted(agent["models"]))
        for parent, agent in agents.items()]
    if result is None:
        raise ValueError("Claude Code did not return a final result event")
    if isinstance(result.get("result"), str):
        (run / "answer.txt").write_text(result["result"])
    if result.get("usage") is not None:
        metadata["reported_turn_usage"].append(result["usage"])
    by_model = result.get("modelUsage") or {}
    metadata["reported_model_usage"] = by_model
    # The final client estimate includes subagents. Unknown prices can appear as zero.
    amount = result.get("total_cost_usd")
    priced = by_model and all(detail.get("costBasis") in ("list", "managed") for detail in by_model.values())
    if priced and isinstance(amount, (float, int)) and Decimal(str(amount)).is_finite() and amount >= 0:
        metadata["reported_total_cost_usd"] = str(amount)
    if result.get("is_error") or result.get("subtype") != "success":
        raise ValueError(f"Claude Code returned {result.get('subtype')!r}; see trace.jsonl")
