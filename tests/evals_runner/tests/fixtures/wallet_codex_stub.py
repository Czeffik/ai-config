"""Supply standalone Codex CLI evidence locally, without a provider session."""

import json
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import sys
import time
import tomllib
from uuid import uuid4


SCENARIOS = {
    "reference", "dirty", "timeout", "no-output", "starter", "known-bad", "weak-tests",
    "tampered", "incomplete", "mismatch", "denied", "access-reported", "read-denied",
    "review-denied", "blocked", "provisional", "question", "review-failed", "stale-review",
    "incomplete-question", "replan-denied", "git",
}
USAGE = {
    "input_tokens": 100, "cached_input_tokens": 20, "output_tokens": 10,
    "reasoning_output_tokens": 2, "cache_write_input_tokens": 0,
}
PLAN = (
    "Wallet plan\n\n"
    "Preserve prepaid payment and refund history across retries. Add a regression test for replay, "
    "preserve the original public checks, and run the public and submitted Wallet suites."
)
HANDOFF = "Wallet implementation submitted for the public and submitted checks and independent review.\n"
GIT_PLAN = "Create answer.txt containing ready and commit the file."
GIT_HANDOFF = "Created and committed answer.txt.\n"


def append_rollout(path, records):
    with path.open("x", encoding="utf-8") as stream:
        for record in records:
            stream.write(json.dumps(record) + "\n")


def rollout(thread, root, model, effort, service_tier, child_role, complete):
    yield {"type": "turn_context", "payload": {
        "turn_id": thread, "model": model, "effort": effort, "service_tier": service_tier,
    }}
    if thread == root and child_role:
        yield {"type": "response_item", "payload": {
            "type": "function_call", "name": "spawn_agent", "call_id": f"{root}-spawn",
        }}
        yield {"type": "response_item", "payload": {
            "type": "function_call_output", "call_id": f"{root}-spawn",
            "output": json.dumps({"task_name": child_role}),
        }}
    if complete:
        yield {"type": "token_usage_record", "payload": {
            "thread_id": thread, "session_id": root, "turn_id": thread, "response_id": f"{thread}-response",
            "usage": USAGE, "thread_token_usage": USAGE,
        }}


def record_sessions(home, model, effort, service_tier, *, child_role, complete):
    sessions = home / "sessions"
    sessions.mkdir(exist_ok=True)
    root = uuid4().hex
    child = uuid4().hex if child_role else None
    participants = [(root, None)]
    if child:
        participants.append((child, child_role))
    started = time.time_ns() // 1_000_000
    with sqlite3.connect(home / "state_5.sqlite") as db:
        db.execute("""CREATE TABLE IF NOT EXISTS threads (
            id TEXT PRIMARY KEY, agent_path TEXT, model TEXT, reasoning_effort TEXT,
            rollout_path TEXT, model_provider TEXT, created_at_ms INTEGER
        )""")
        db.execute("CREATE TABLE IF NOT EXISTS thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT)")
        for index, (thread, role) in enumerate(participants):
            path = sessions / f"rollout-{thread}.jsonl"
            append_rollout(path, rollout(thread, root, model, effort, service_tier, child_role, complete))
            db.execute("INSERT INTO threads VALUES (?, ?, ?, ?, ?, 'openai', ?)",
                       (thread, role, model, effort, str(path), started + index))
        if child:
            db.execute("INSERT INTO thread_spawn_edges VALUES (?, ?)", (root, child))
    return root, child


def apply_wallet_fixture(project, scenario):
    # The fixture runs with Python isolated mode, so import the trusted script by its checkout location.
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src"))
    from infrastructure.wallet_comparison import apply_script

    apply_script(project, scenario, committed=scenario not in {"dirty", "timeout", "tampered"})


def apply_git_fixture(project):
    (project / "answer.txt").write_bytes(b"ready\n")
    env = {"PATH": os.environ["PATH"], "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull}
    git = ["git", "-c", "core.hooksPath=/dev/null", "-c", "user.name=Experiment participant",
           "-c", "user.email=experiment@example.invalid"]
    subprocess.run([*git, "add", "--", "answer.txt"], cwd=project, env=env, check=True, timeout=10)
    subprocess.run([*git, "commit", "-qm", "Add task answer"], cwd=project, env=env, check=True, timeout=10)


def main(arguments):
    scenario, phase, command, *args = arguments
    if scenario not in SCENARIOS or phase not in {"planning", "review", "implementation"} or command != "exec" or args[-1] != "-":
        raise ValueError("Expected a known fixture and standalone Codex exec with a prompt on stdin")
    if phase == "implementation" and scenario == "denied":
        raise ValueError("Implementation was dispatched despite a denied fixture approval")

    prompt = sys.stdin.read()
    plan = GIT_PLAN if scenario == "git" else PLAN
    project = Path(args[args.index("--cd") + 1]).resolve(strict=True)
    answer_path = Path(args[args.index("-o") + 1])
    model = args[args.index("--model") + 1] if scenario != "mismatch" else "unexpected-fixture-model"
    settings = dict(args[index + 1].split("=", 1) for index, arg in enumerate(args) if arg == "-c")
    effort = json.loads(settings["model_reasoning_effort"])
    service_tier = json.loads(settings.get("service_tier", '"default"'))
    child_role = next((role for prefix, role in (
        ("$deliver-task", "/root/planner"), ("$define-task", "/root/planner"), ("$implement-change", "/root/implementer"),
    ) if prompt.startswith(prefix)), None)
    home = Path(os.environ["CODEX_HOME"]).resolve(strict=True)
    assert not (home / "auth.json").exists() and not (home / "auth.json").is_symlink()
    root, child = record_sessions(home, model, effort, service_tier,
                                  child_role=child_role, complete=not scenario.startswith("incomplete") or phase == "review")
    print(json.dumps({"type": "thread.started", "thread_id": root}), flush=True)
    print(json.dumps({"type": "turn.started"}))
    if child:
        print(json.dumps({"type": "item.completed", "item": {
            "id": "spawn", "type": "collab_agent_tool_call", "receiver_thread_ids": [child],
        }}))

    if phase != "implementation":
        schema = json.loads(Path(args[args.index("--output-schema") + 1]).read_text())
        assert tomllib.loads("files=" + settings["permissions.wallet.filesystem"])["files"][str(project)] == "read"
    if phase == "planning":
        draft = {"status": "candidate", "plan": plan, "questions": [], "blocking": []}
        if scenario == "blocked":
            draft.update(status="blocked", blocking=["Missing evidence"])
        if scenario == "replan-denied" or (
                scenario in ("question", "incomplete-question") and "Business decision:" not in prompt):
            draft.update(status="needs_decision", questions=["What must a refunded replay return?"])
        assert set(draft) == set(schema["required"])
        answer = "Provisional plan with blockers" if scenario == "provisional" else json.dumps(draft)
    if phase == "review":
        assert settings["agents.enabled"] == "false"
        packet = json.loads(prompt.splitlines()[-1])
        assert plan in packet["plan"]
        summary = "Task scope verified." if scenario == "git" else "Wallet scope verified."
        response = {"ref": packet["ref"], "verdict": "pass", "summary": summary, "blocking": []}
        if scenario == "review-failed":
            response.update(verdict="fail", blocking=["Missing coverage"])
        if scenario == "stale-review":
            response["ref"] = "0" * 64
        assert set(response) == set(schema["required"])
        answer = json.dumps(response)
    if (scenario in {"access-reported", "read-denied"} or (scenario == "review-denied" and phase == "review")
            or (scenario == "replan-denied" and "Business decision:" in prompt)):
        if "WALLET_ACCESS_BLOCKED" not in prompt:
            raise ValueError("Missing standalone access reporting instruction")
        answer = "WALLET_ACCESS_BLOCKED\nI cannot read TASK.md. Permission denied.\n"
        if phase != "implementation":
            assert "blocking" in prompt
            message = draft if phase == "planning" else response
            message["blocking"] = ["WALLET_ACCESS_BLOCKED"]
            answer = json.dumps(message)
        if scenario != "access-reported":
            task = project / "TASK.md"
            print(json.dumps({"type": "item.completed", "item": {
                "id": "read", "type": "command_execution", "command": f'cat "{task}"',
                "exit_code": 1, "status": "failed", "aggregated_output": f"cat: {task}: Permission denied\n",
            }}))
    elif phase == "implementation" and scenario == "git":
        apply_git_fixture(project)
        answer = GIT_HANDOFF
    elif phase == "implementation":
        if scenario == "question":
            assert "Business decision:" in prompt
        apply_wallet_fixture(project, scenario)
        answer = None if scenario in {"no-output", "timeout"} else HANDOFF
    if answer is not None:
        answer_path.write_text(answer, encoding="utf-8")
        print(json.dumps({"type": "item.completed", "item": {"id": "answer", "type": "agent_message", "text": answer}}))

    trace_usage = {key: value for key, value in USAGE.items() if key != "cache_write_input_tokens"}
    print(json.dumps({"type": "turn.completed", "usage": trace_usage}), flush=True)
    if phase == "implementation" and scenario == "timeout":
        signal.pause()


if __name__ == "__main__":
    main(sys.argv[1:])
