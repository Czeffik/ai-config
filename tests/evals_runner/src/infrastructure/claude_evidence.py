"""Read Claude traces for analysis."""

import json

from domain.claude_evidence import ClaudeTrace
from infrastructure.source_evidence import fixture_evidence


def claude_actors(directory, metadata):
    records, body = fixture_evidence(directory)
    project = (directory / "project").resolve()
    trace = ClaudeTrace(project, metadata.get("provider"), records, body, lambda path: path.resolve())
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
