"""CLI adapters for isolated research evaluations."""

from decimal import Decimal
import json


def client_command(args, run):
    effort = args.effort if args.effort != "default" else None
    if args.client == "claude":
        return claude_command(args.model, effort)
    return codex_command(run, args.provider, args.model, effort)


def claude_command(model, effort):
    read_tools = "Read,Glob,Grep,Skill,Agent"
    command = ["claude", "--print", "--verbose", "--output-format", "stream-json",
               "--model", model, "--setting-sources", "project",
               "--tools", read_tools, "--allowedTools", read_tools,
               "--permission-mode", "dontAsk", "--strict-mcp-config",
               "--disallowedTools", "mcp__*"]
    if effort:
        command.extend(["--effort", effort])
    return command


def codex_command(run, provider, model, effort):
    command = ["codex", "exec", "--sandbox", "read-only", "--json",
               "--model", model, "--cd", str(run / "project"), "-o", str(run / "answer.txt"),
               "-c", f"model_provider={json.dumps(provider)}"]
    if effort:
        command.extend(["-c", f"model_reasoning_effort={json.dumps(effort)}"])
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


def observe_claude_message(event, root_models, agents):
    message = event["message"]
    parent = event.get("parent_tool_use_id")
    models = agents.setdefault(parent, {"models": set()})["models"] if parent else root_models
    if message.get("model") and message["model"] != "<synthetic>":
        models.add(message["model"])

    for block in message.get("content", []):
        if block.get("type") != "tool_use" or block.get("name") not in ("Agent", "Task"):
            continue
        agent = agents.setdefault(block["id"], {"models": set()})
        args = block["input"]
        agent.update({key: args[key] for key in ("description", "subagent_type") if key in args})
        agent["requested_model"] = args.get("model")
        agent["requested_effort"] = args.get("effort")


def claude_team_cost(amount, model_usage):
    # The final client estimate includes subagents. Unknown prices can appear as zero.
    if type(amount) not in (float, int) or not model_usage:
        return None
    if not all(detail.get("costBasis") in ("list", "managed") for detail in model_usage.values()):
        return None
    if not Decimal(str(amount)).is_finite() or amount < 0:
        return None
    return str(amount)


def record_claude_result(result, run, metadata):
    if result is None:
        raise ValueError("Claude Code did not return a final result event")
    if isinstance(result.get("result"), str):
        (run / "answer.txt").write_text(result["result"])
    if result.get("usage") is not None:
        metadata["reported_turn_usage"].append(result["usage"])
    metadata["reported_model_usage"] = result.get("modelUsage") or {}
    cost = claude_team_cost(result.get("total_cost_usd"), metadata["reported_model_usage"])
    if cost is not None:
        metadata["reported_total_cost_usd"] = cost
    if result.get("is_error") or result.get("subtype") != "success":
        raise ValueError(f"Claude Code returned {result.get('subtype')!r}; see trace.jsonl")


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
            observe_claude_message(event, root_models, agents)
        elif event.get("type") == "result":
            result = event

    metadata["observed_root_models"] = sorted(root_models)
    metadata["effective_root_model"] = next(iter(root_models)) if len(root_models) == 1 else None
    metadata["observed_agents"] = [
        dict(agent, parent_tool_use_id=parent, models=sorted(agent["models"]))
        for parent, agent in agents.items()]
    record_claude_result(result, run, metadata)
