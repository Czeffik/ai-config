"""Read completed Codex trees from an explicitly scoped private cell."""
from collections import Counter
from pathlib import Path

from domain.parsing import parse_answer
from domain.shuttle_pairs import claim, quantity, require
from infrastructure.account_usage import completed_trace_usage, read_team, verify_child_receipt


def thread_usage(home, root, thread, roles, seen):
    path = Path(thread.rollout).resolve(strict=True)
    require(path.is_relative_to(home) and path.suffix == ".jsonl" and thread.provider == "openai",
            "Unscoped rollout or provider")
    turns, launches, responses = set(), set(), []
    totals, last = Counter(), None
    with path.open() as stream:
        for line in stream:
            event = parse_answer(line)
            payload = event["payload"]
            if event["type"] == "turn_context":
                require(payload["model"] == thread.model and payload["effort"] == thread.effort,
                        "Assignment changed within session")
                turns.add(payload["turn_id"])
            elif event["type"] == "response_item":
                verify_child_receipt(payload, launches, roles)
            elif event["type"] == "token_usage_record" and payload["thread_id"] == thread.thread_id:
                require(payload["session_id"] == root and payload["turn_id"] in turns, "Wrong response scope")
                claim(payload["response_id"], seen)
                usage = payload["usage"]
                totals.update({k: quantity(v) for k, v in usage.items()})
                last = payload["thread_token_usage"]
                responses.append(dict(id=payload["response_id"], input=usage["input_tokens"],
                                      cached=usage["cached_input_tokens"], output=usage["output_tokens"],
                                      cache_write=usage.get("cache_write_input_tokens"),
                                      reasoning=usage.get("reasoning_output_tokens", usage.get("reasoning_tokens"))))
    require(responses and dict(totals) == last, "Missing or unreconciled counters")
    return responses, totals


def client_export(home, traces, inventory, binding):
    home = home.resolve(strict=True)
    database = home / "state_5.sqlite"
    require(not database.is_symlink() and home != (Path.home() / ".codex").resolve(), "Use a dedicated home")
    roster = {row["id"]: row for row in inventory}
    require(roster and len(roster) == len(inventory), "Missing or repeated session")
    sessions, seen = [], set()
    for trace in traces:
        events = [parse_answer(line) for line in trace.read_text().splitlines()]
        require(events and events[0]["type"] == "thread.started"
                and sum(event["type"] == "turn.completed" for event in events) == 1
                and all(event["type"] not in ("turn.failed", "error") for event in events),
                "Use independent accounting for incomplete or multi-turn CLI traces")
        root = events[0]["thread_id"]
        threads = read_team(database, root)
        reported = completed_trace_usage(events, threads)
        roles = {thread.role for thread in threads}
        for thread in threads:
            require(thread.thread_id in roster, "Unlisted or repeated linked session")
            row = roster.pop(thread.thread_id)
            records, totals = thread_usage(home, root, thread, roles, seen)
            if thread.thread_id == root:
                require(reported and all(totals.get(key) == value for key, value in reported.items()),
                        "Root usage disagrees with trace")
            sessions.append(dict(id=thread.thread_id, attempt=row["attempt"], role=row["role"],
                                 seconds=quantity(row["seconds"]), responses=records, complete=True,
                                 observed=dict(model=thread.model, effort=thread.effort)))
    require(not roster, "Missing session in isolated client database")
    return dict(binding=binding, source="client-export", sessions=sessions)
