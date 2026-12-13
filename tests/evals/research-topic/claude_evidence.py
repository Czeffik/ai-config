"""Reconstruct local Claude activity in stream order, keyed by Agent tool IDs."""

import json

from source_evidence import fixture_evidence, source_observation, visible_text


AGENT_TOOLS = {"Agent", "Task"}


def participant(role, provider):
    return {"role": role, "provider": provider, "models": [], "model": None, "effort": None,
            "events": [], "skill_loaded": False, "used_tools": False}


def launch(call):
    args = call["input"]
    spawn = {"task_name": call["id"]}
    for key in ("description", "subagent_type", "model"):
        if isinstance(args.get(key), str):
            spawn[key] = args[key]
    if isinstance(args.get("effort"), str):
        spawn["reasoning_effort"] = args["effort"]
    if isinstance(args.get("prompt"), str):
        spawn["assignment_excerpt"] = args["prompt"][:2400]
    return spawn


class ClaudeTrace:
    def __init__(self, directory, provider):
        self.records, self.body = fixture_evidence(directory)
        self.project = (directory / "project").resolve()
        self.actors = {None: participant("root", provider)}
        self.seen = set()
        self.pending = {}

    def tool_call(self, parent, call, time):
        key, name = call.get("id"), call.get("name")
        if not isinstance(key, str) or not key or key in self.pending or key in self.actors:
            raise ValueError("Invalid Claude tool ID")
        if not isinstance(name, str) or not name or not isinstance(call.get("input"), dict):
            raise ValueError("Invalid Claude tool call")
        actor = self.actors[parent]
        actor["used_tools"] = True
        self.pending[key] = (parent, call)
        if name in AGENT_TOOLS:
            self.actors[key] = participant(key, actor["provider"])
            actor["events"].append({"time": time, "spawn": launch(call)})

    def tool_result(self, parent, result, time):
        key = result.get("tool_use_id")
        if not isinstance(key, str) or key not in self.pending or self.pending[key][0] != parent:
            raise ValueError("Unlinked Claude tool result")
        _, call = self.pending.pop(key)
        name, args = call["name"], call["input"]
        if result.get("is_error"):
            if name in AGENT_TOOLS and key not in self.seen:
                del self.actors[key]
            return
        content = result.get("content", "")
        if not isinstance(content, (str, list)):
            raise ValueError("Unsupported Claude tool result")
        output = visible_text(content)
        actor = self.actors[parent]
        if name in AGENT_TOOLS:
            # A returned note can quote source text without a read by the caller.
            if output.strip() and not args.get("run_in_background"):
                self.actors[key]["events"].append({"time": time, "final_answer": output[:1700],
                                                   "delivered_to_root": parent is None})
        elif name == "Skill" and args.get("skill") in ("research-topic", "/research-topic"):
            actor["skill_loaded"] = True
        elif name in ("Read", "Grep", "Glob"):
            if self.body and self.body in output:
                actor["skill_loaded"] = True
            command = f"{name} {json.dumps(args, ensure_ascii=False)}"
            observation = source_observation(command, output, self.records)
            if observation and "sources" in observation:
                target = (self.project / args.get("file_path", args.get("path", "."))).resolve()
                for source in observation["sources"]:
                    record = self.project / "sources" / source
                    if target != record and not (name == "Grep" and target in (self.project, record.parent)):
                        return
            if observation:
                actor["events"].append({"time": time, **observation})

    def message(self, event, time):
        parent = event.get("parent_tool_use_id")
        message = event.get("message")
        if not isinstance(parent, str | None) or parent not in self.actors or not isinstance(message, dict):
            raise ValueError("Unlinked Claude message")
        actor = self.actors[parent]
        blocks = message.get("content")
        if event["type"] == "user" and isinstance(blocks, str):
            blocks = [{"type": "text", "text": blocks}]
        if not isinstance(blocks, list) or not all(isinstance(b, dict) and b.get("type") for b in blocks):
            raise ValueError("Unsupported Claude message content")
        if event["type"] == "assistant":
            self.seen.add(parent)
            model = message.get("model")
            if isinstance(model, str) and model and model != "<synthetic>" and model not in actor["models"]:
                actor["models"].append(model)
            for block in blocks:
                if block["type"] == "tool_use":
                    self.tool_call(parent, block, time)
        else:
            if self.body and self.body in visible_text(b for b in blocks if b["type"] == "text"):
                actor["skill_loaded"] = True
            for block in blocks:
                if block["type"] == "tool_result":
                    self.tool_result(parent, block, time)

    def finish(self, end):
        # A visible child stream can lack the final note returned to its caller.
        if not end or None not in self.seen or self.pending.keys() - self.seen:
            raise ValueError("Incomplete Claude trace")
        self.actors[None]["events"].append({"time": end, "final_answer": True})
        for key, actor in self.actors.items():
            if len(actor["models"]) == 1:
                actor["model"] = actor["models"][0]
            if key not in self.seen:
                actor["used_tools"] = actor["skill_loaded"] = None
        return list(self.actors.values())


def claude_actors(directory, metadata):
    trace = ClaudeTrace(directory, metadata.get("provider"))
    end = None
    with (directory / "trace.jsonl").open() as stream:
        for time, line in enumerate(stream, 1):
            event = json.loads(line)
            if not isinstance(event, dict) or not event.get("type") or end:
                raise ValueError("Invalid Claude event stream")
            if event["type"] in ("assistant", "user"):
                trace.message(event, time)
            elif event["type"] == "result":
                answer = event.get("result")
                if (event.get("is_error") or event.get("subtype") != "success"
                        or not isinstance(answer, str) or not answer.strip()):
                    raise ValueError("Missing successful Claude result")
                end = time
    return trace.finish(end)
