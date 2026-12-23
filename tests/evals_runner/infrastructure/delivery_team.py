"""Keep scoped delivery evidence before the isolated Codex home is removed."""

from collections import defaultdict
import json
from pathlib import Path
import sqlite3

from domain.delivery_team import _name, _routing
from infrastructure.account_usage import TOKEN_TYPES, count_responses, read_team, summarize
from infrastructure.review_evidence import summarize_thread


NAME_REJECTION = "agent_name must use only lowercase letters, digits, and underscores"


def _records(directory, threads, root, effort):
    skill = directory / "project/skills/implement-change/SKILL.md"
    body = ""
    if skill.is_file() and skill.resolve().is_relative_to((directory / "project").resolve()):
        body = skill.read_text().split("---\n", 2)[-1].strip()
    launches = defaultdict(list)
    observations = []
    loaded = False
    failures = []
    for thread in threads:
        coordinator = thread.thread_id == root
        role = None if coordinator else thread.role
        evidence = summarize_thread(thread.rollout, role, {}, body if coordinator else "")
        # A session row may reflect only the last turn of a resumed assignment.
        rejected = set()
        with Path(thread.rollout).open() as rollout:
            for line in rollout:
                record = json.loads(line)
                payload = record["payload"]
                if (coordinator and record["type"] == "response_item" and payload["type"] == "function_call_output"
                        and payload.get("output") == NAME_REJECTION and payload.get("call_id")):
                    rejected.add(payload["call_id"])
                if record["type"] == "turn_context" and record["payload"].get("effort") not in (None, effort):
                    failures.append(f"{role or 'root'} used a different effort during the assignment")
                    break
        if coordinator:
            loaded = evidence["skill_loaded"]
        events = []
        for event in evidence["events"]:
            if coordinator and "spawn" in event:
                launch = event["spawn"]
                # Only a confirmed client-side name rejection proves no child started.
                if event["call_id"] in rejected:
                    event["rejected"] = NAME_REJECTION
                else:
                    launches[_name(launch.get("task_name"))].append(launch)
                events.append(event)
            elif "message" in event and not event.get("contains_encrypted_content"):
                events.append(event)
            elif not coordinator and "final_answer" in event:
                events.append(event)
        observations.append({"role": role or "root", "events": events})
    return observations, launches, loaded, failures


def interrupted_team(directory: Path, home: Path) -> list:
    """Keep only linked identities and reconciled counters, never claim complete usage."""
    home = home.resolve()
    database = home / "state_5.sqlite"
    invalid = (OSError, sqlite3.Error, ValueError, KeyError, TypeError, AttributeError)
    try:
        with (directory / "trace.jsonl").open() as trace:
            start = json.loads(trace.readline())
        root = start["thread_id"]
        if start["type"] != "thread.started" or not root or not database.resolve().is_relative_to(home):
            return []
        threads = read_team(database, root)
    except invalid:
        return []
    roles = {thread.role for thread in threads}
    actors = []
    for thread in threads:
        actor = thread.identity()
        actors.append(actor)
        try:
            path = Path(thread.rollout).resolve()
            if not path.is_relative_to(home) or path.suffix != ".jsonl":
                continue
            count, usage = count_responses(path, thread.thread_id, root, thread.model, set(), roles)
            actor.update(responses=count, observed_tokens=dict(usage))
        except invalid:
            continue
    return actors


def observe(directory: Path, home: Path, team: dict, effort: str, rates_file: Path | None) -> dict:
    """Verify one CLI invocation without falling back to the user's database."""
    home = Path(home).resolve()
    database = home / "state_5.sqlite"
    result = {"roles": [], "cost_usd": None, "accounting_error": None, "price_basis": None,
              "rates_usd_per_million": {}, "tokens": None, "routing": "unverified",
              "gaps": [], "skill_loaded": False, "observations": []}
    try:
        events = [json.loads(line) for line in (directory / "trace.jsonl").read_text().splitlines()]
        if (not events or not all(isinstance(e, dict) and e.get("type") for e in events)
                or events[0]["type"] != "thread.started" or not events[0].get("thread_id")
                or events[-1]["type"] != "turn.completed" or not database.resolve().is_relative_to(home)):
            raise ValueError("Incomplete isolated session")
        root = events[0]["thread_id"]
        threads = read_team(database, root)
        if any(t.rollout and (not Path(t.rollout).resolve().is_relative_to(home)
                              or Path(t.rollout).resolve().name == "auth.json") for t in threads):
            raise ValueError("Unexpected rollout outside the isolated home")
        result.update(summarize(directory, database, rates_file))
        counts = [row.get(key) for row in result["roles"] for key in TOKEN_TYPES]
        missing = []
        # Unknown rates still leave reconciled counters on every role.
        if counts and all(type(n) is int and n >= 0 for n in counts):
            result["tokens"] = sum(counts)
        else:
            missing.append("Whole-team usage could not be reconciled")
        observations, launches, loaded, failures = _records(directory, threads, root, effort)
        result.update(observations=observations, skill_loaded=loaded)
        result["routing"], result["gaps"] = _routing(threads, root, team, effort, launches, loaded, failures, missing)
    except (OSError, sqlite3.Error, ValueError, KeyError, TypeError, AttributeError):
        result["gaps"].append("Incomplete or unreadable isolated session evidence")
        if result["tokens"] is None and not result["accounting_error"]:
            result["accounting_error"] = result["gaps"][-1]
    return result
