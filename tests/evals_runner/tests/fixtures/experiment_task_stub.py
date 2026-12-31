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
QUESTION = "May an opening Wallet balance be zero?"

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
        "role": role, "step": None if role in ("planner", "planReviewer") else "wallet",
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
        if mode == "budget-block":
            stop = "Insufficient call budget."
            report.update(phase="blocked", stop=stop, plan=None, guidanceDigest=None, review=None, calls=[],
                          generation=1, history=[{"event": "stopped", "evidence": stop}])
        if mode == "no-output":
            stop = "Codex exec returned invalid output."
            report.update(phase="planning", stop=stop, plan=None, review=None, guidanceDigest=None)
            report["calls"] = [{**call("planner", 1, stop), "sessionId": None, "usage": None}]
        if mode.startswith("review-question"):
            report.update(phase="questions")
            report["review"].update(questions=[QUESTION], blocking=["Test the CLI mapping."])
            if mode == "review-question-no-receipt":
                report["calls"].pop()
        if mode in ("missing-evidence", "unresolved-evidence"):
            report["review"]["missingEvidence"] = ["Show that the service can be controlled."]
            if mode == "missing-evidence":
                report.update(phase="blocked", stop="Supply missing evidence.")
        if mode == "unresolved-question":
            report["review"]["questions"] = [QUESTION]
        if mode.startswith(("question", "revision")):
            report.update(phase="questions", guidanceDigest=None, review=None)
            report["plan"].update(questions=[QUESTION], steps=[])
            if mode.startswith("question-retained-"):
                report["review"] = {"summary": "Earlier review", "blocking": ["Missing Wallet policy"], "risks": []}
                if mode == "question-retained-evidence":
                    report["review"].update(blocking=[], missingEvidence=["Show the CLI test seam."])
                if mode == "question-retained-no-receipt":
                    report["calls"].pop()
                report["calls"].append(call("planner", 3))
            else:
                report["calls"].pop()
            if mode == "question-pending":
                report["pending"] = "planner"
            if mode == "question-stale-guidance":
                report["guidanceDigest"] = "sha256:" + "c" * 64
            if mode == "question-tokens":
                report["totals"] = {"inputTokens": 10, "outputTokens": 5}
    else:
        report = json.loads(snapshot.read_text())
        if action == "revise":
            task_id, text, ref_flag, ref, config_flag, config, live = operands
            assert (task_id, ref_flag, ref, config_flag, config, live) == (
                TASK_ID, "--ref", report["ref"], "--config", str(evidence / "recipe.json"), "--live",
            )
            revision = report["revision"] + 1
            report.update(
                phase="reviewed", revision=revision, ref=f"{revision:064x}",
                instructions=[*report["instructions"], text], guidanceDigest="sha256:" + "c" * 64,
                review={"summary": "New review", "blocking": [], "risks": []},
            )
            report["plan"].update(questions=[], steps=[
                {"id": "wallet", "files": ["README.md"], "scope": [{"files": ["README.md"], "subjects": ["code"]}]},
            ])
            index = len(report["calls"]) + 1
            report["calls"].extend([call("planner", index), call("planReviewer", index + 1)])
            if mode == "revision-questions" and revision == 2:
                report.update(phase="questions", guidanceDigest=None, review=None)
                report["plan"].update(questions=["What is the maximum Wallet balance?"], steps=[])
                report["calls"].pop()
            if mode == "revision-instructions":
                report["instructions"][-1] += " Changed."
            if mode == "revision-number":
                report["revision"] += 1
            if mode == "revision-stale-ref":
                report["ref"] = REFERENCE
            if mode == "revision-reused-reviewer":
                report["calls"][-1]["sessionId"] = report["calls"][-2]["sessionId"]
            if mode == "revision-changed-receipt":
                report["calls"][0]["usage"]["inputTokens"] += 1
            if mode == "revision-blocked":
                report.update(phase="blocked", stop="Revise the plan to address the blocking findings.")
                report["review"]["blocking"] = ["Missing Wallet policy"]
            if mode.startswith("revision-preflight"):
                report.update(phase="blocked", stop="Missing required file.", review=None, guidanceDigest=None)
                report["calls"].pop()
                report["history"].append({"event": "infeasible", "evidence": report["stop"]})
                report["generation"] = len(report["history"])
                if mode == "revision-preflight-stale":
                    report["history"][0]["event"] = "changed"
                if mode == "revision-preflight-other":
                    report["history"][-1]["evidence"] = "Other reason."
            if mode == "revision-no-output":
                stop = "Codex exec returned invalid output."
                report.update(phase="planning", stop=stop, plan=None, review=None, guidanceDigest=None)
                report["calls"][-2:] = [call("planner", index, stop)]
            if mode == "revision-interrupted":
                report.update(phase="planning", pending="planner", review=None, guidanceDigest=None)
                report["calls"] = report["calls"][:-2]
                snapshot.write_text(json.dumps(report))
                os.kill(os.getpid(), signal.SIGTERM)
        elif action == "approve":
            assert operands == [TASK_ID, "--ref", report["ref"], "--delegated"]
            report.update(approval="operator" if mode in ("approval", "revision-approval") else "delegated",
                          phase="approved")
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
            index = len(report["calls"]) + 1
            report["calls"] += [call("implementer", index, stop)]
            if mode == "settled-timeout":
                report.update(phase="correcting", stop=stop)
                report["calls"] += [{**call("corrector", index + 1, stop), "usage": None}]
            else:
                git("commit", "-qm", "Deliver Wallet", cwd=target)
                report.update(head=git("rev-parse", "HEAD", cwd=target), phase="ready", committedSteps=1)
                report["calls"] += [call("finalReviewer", index + 1)]
                tree = git("rev-parse", "HEAD^{tree}", cwd=target)
                report["changes"] = [{"step": "wallet", "head": report["head"], "parent": report["base"],
                                      "tree": tree, "attempt": 1, "reviewSession": f"local-session-{index + 1}",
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
            if mode in ("review-question-conflict", "review-verdict-conflict"):
                report["history"][-1]["evidence"][0]["questions"] = ["A different question."]
            if mode == "report-guidance" and report["phase"] == "ready":
                report["guidanceDigest"] = "sha256:" + "d" * 64
            if mode == "reviewed-report" and report["phase"] == "reviewed":
                report["calls"][-1]["guidance"] = None
            if mode == "question-report":
                report["plan"]["questions"] = ["A different question."]
            if mode == "question-receipt":
                report["calls"][-1]["sessionId"] = None
            report["reservedCalls"] = report["callCount"] = len(report["calls"])
            print(json.dumps(report))
            return 0
        else:
            raise AssertionError(f"Unexpected invocation: {action}")

    if action in ("plan", "revise") and (report["phase"] in ("reviewed", "questions")
                                         or (report["phase"] == "blocked" and report["guidanceDigest"] is not None)):
        role = report["calls"][-1]["role"]
        answer = report["plan"] if role == "planner" else report["review"]
        report.setdefault("history", []).append({"event": role, "evidence": [answer]})
        report["generation"] = len(report["history"])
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
