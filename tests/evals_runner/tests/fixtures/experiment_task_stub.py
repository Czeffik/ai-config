"""Local ai-runner task CLI protocol stub used with disposable Git worktrees."""

import json
from pathlib import Path
import os
import signal
import subprocess
import sys


TASK_ID = "a0123456789b"
REFERENCE = "1" * 64
BRANCH = f"ai-runner/task-{TASK_ID}"

GUIDANCE = {
    "digest": "sha256:" + "d" * 64, "templateDigest": "sha256:" + "e" * 64,
    "deliveredDigest": "sha256:" + "f" * 64,
    "selected": [{"source": "distribution:rules/collaboration.md#working-mode",
                  "revision": "a" * 40, "digest": "sha256:" + "1" * 64, "excerptDigest": "sha256:" + "2" * 64}],
}


def git(*args, cwd=None):
    return subprocess.check_output(
        ["git", "-c", "core.hooksPath=/dev/null", "-c", "user.name=Task stub",
         "-c", "user.email=task@example.invalid", *args],
        cwd=cwd,
        stderr=subprocess.DEVNULL,
    ).decode().strip()


def call(role, index, stop=None):
    return {
        "role": role, "step": "wallet" if index > 2 else None,
        "sessionId": f"local-session-{index}", "durationMs": 125,
        "guidance": GUIDANCE, "actualModel": None, "actualEffort": None, "error": stop,
        "usage": {"inputTokens": 10, "cachedInputTokens": 3, "outputTokens": 5, "reasoningOutputTokens": None},
    }


def main():
    home_flag, home, json_flag, task, action, *operands = sys.argv[1:]
    assert (home_flag, json_flag, task) == ("--home", "--json", "task")
    project = Path.cwd()
    evidence = Path(home).parent
    mode = os.environ["TASK_STUB_MODE"]
    task_dir = Path(home) / "project-tasks" / TASK_ID
    snapshot = task_dir / "report.json"
    target = task_dir / "worktree"
    with (evidence / "commands.jsonl").open("a") as commands:
        commands.write(json.dumps([action, *operands]) + "\n")

    if action == "plan":
        prompt, config_flag, config, live = operands
        assert (config_flag, live) == ("--config", "--live")
        task_dir.mkdir(parents=True)
        base = git("rev-parse", "HEAD")
        recipe = json.loads(Path(config).read_text())
        team = recipe["models"]
        path = "src/test/java/PublicChecks.java" if mode == "scope" else "README.md"
        report = {
            "version": 2, "id": TASK_ID, "repo": str(project), "base": base, "head": base, "request": prompt,
            "launcher": {"revision": "a" * 40, "path": "config/models.json", "digest": "sha256:" + "b" * 64},
            "guidanceDigest": "sha256:" + "c" * 64,
            "instructions": [], "revision": 1, "ref": REFERENCE, "plan": {
                "summary": "Wallet change", "criteria": ["Exercise the Wallet flow"], "questions": [],
                "steps": [{"id": "wallet", "files": [path],
                           "scope": [{"files": [path], "subjects": ["code"]}]}],
            },
            "project": {**recipe, "policy": "a" * 64, "recipePath": "../task/recipe.json"},
            "team": team, "phase": "reviewed", "pending": None, "stop": None,
            "approval": None, "review": {"summary": "Reviewed", "blocking": [], "risks": []},
            "branch": BRANCH, "worktree": str(target), "committedSteps": 0, "verification": [], "codeReviews": [],
            "calls": [call("planner", 1), call("planReviewer", 2)],
        }
        if mode == "recipe":
            report["project"]["checks"] = [["untrusted-check"]]
        if mode == "team":
            report["team"] = {**team, "planner": {"model": "unexpected", "effort": "low"}}
        if mode == "base":
            report["base"] = "0" * 40
        if mode == "launcher":
            report["launcher"]["revision"] = "0" * 40
        if mode == "missing-guidance":
            report["guidanceDigest"] = None
        if mode == "no-output":
            stop = "Codex exec returned invalid output."
            report.update(phase="planning", stop=stop, plan=None, review=None, guidanceDigest=None)
            report["calls"] = [{**call("planner", 1, stop), "sessionId": None, "usage": None}]
    else:
        report = json.loads(snapshot.read_text())
        if action == "approve":
            assert operands == [TASK_ID, "--ref", REFERENCE, "--delegated"]
            report.update(approval="operator" if mode == "approval" else "delegated", phase="approved")
            if mode == "approval-guidance":
                report["guidanceDigest"] = "sha256:" + "d" * 64
        elif action == "execute":
            assert operands == [TASK_ID, "--live", "--trust-project"]
            git("worktree", "add", "-qb", BRANCH, str(target), report["base"])
            (target / "README.md").write_text("Wallet delivery\n")
            if mode != "settled-timeout":
                git("add", "README.md", cwd=target)
            if mode == "outer-timeout":
                report.update(phase="implementing", pending="implementer")
                snapshot.write_text(json.dumps(report))
                detached = subprocess.Popen(
                    [sys.executable, "-c", "import signal; signal.pause()"],
                    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                    start_new_session=True,
                )
                (evidence / "detached.pid").write_text(str(detached.pid))
                signal.pause()
            stop = "Codex exec timed out." if mode == "settled-timeout" else None
            report["calls"] += [call("implementer", 3, stop)]
            if mode == "settled-timeout":
                report.update(phase="correcting", stop=stop)
                report["calls"] += [{**call("corrector", 4, stop), "usage": None}]
            else:
                git("commit", "-qm", "Deliver Wallet", cwd=target)
                report.update(head=git("rev-parse", "HEAD", cwd=target), phase="ready", committedSteps=1)
                report["calls"] += [call("finalReviewer", 4)]
                tree = git("rev-parse", "HEAD^{tree}", cwd=target)
                report["changes"] = [{"step": "wallet", "head": report["head"], "parent": report["base"],
                                      "tree": tree, "attempt": 1, "reviewSession": "local-session-4",
                                      "guidance": {**GUIDANCE, "role": "runner",
                                                   "scope": report["plan"]["steps"][0]["scope"]}}]
                report["verification"] = [{"argv": argv, "passed": True, "exitCode": 0, "tree": tree, "attempt": 1,
                                           "verifiedSuites": [argv[-1]], "durationMs": 1}
                                          for argv in report["project"]["checks"]]
                if mode == "unverified-suite":
                    report["verification"][-1]["verifiedSuites"] = []
                if mode == "unverified-review":
                    report["changes"][0]["reviewSession"] = "different-session"
            if mode == "redirect":
                (target / ".git").write_text(f"gitdir: {project / '.git'}\n")
            if mode == "different-branch":
                git("switch", "-qc", "alternate", cwd=target)
            if mode == "wrong-tip":
                git("reset", "--soft", report["base"], cwd=target)
            if mode == "reported-ref":
                report["ref"] = "2" * 64
            if mode == "mismatch-observed":
                report["calls"][0].update(actualModel="different-model", actualEffort="high", actualServiceTier="priority")
            if mode == "repeated-session":
                report["calls"][-1]["sessionId"] = report["calls"][0]["sessionId"]
        elif action == "report":
            assert operands == [TASK_ID]
            if mode == "report-guidance" and report["phase"] == "ready":
                report["guidanceDigest"] = "sha256:" + "d" * 64
            if mode == "reviewed-report" and report["phase"] == "reviewed":
                report["calls"][-1]["guidance"] = None
            report["reservedCalls"] = report["callCount"] = len(report["calls"])
            print(json.dumps(report))
            return 0
        else:
            raise AssertionError(f"Unexpected invocation: {action}")

    for role_call in report["calls"]:
        role_call["requested"] = report["project"]["models"][role_call["role"]]
    report["reservedCalls"] = report["callCount"] = len(report["calls"])
    snapshot.write_text(json.dumps(report))
    if action == "execute" and mode == "execute-guidance":
        report["guidanceDigest"] = "sha256:" + "d" * 64
    print(json.dumps({key: value for key, value in report.items() if key != "calls"}))
    return int(bool(report["stop"]))


if __name__ == "__main__":
    sys.exit(main())
