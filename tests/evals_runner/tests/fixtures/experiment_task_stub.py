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
EXECUTION_RESERVE = "Reserved call budget required for remaining mandatory roles."
QUESTION = "May an opening Wallet balance be zero?"
REFINEMENT = "distribution:skills/define-task/references/plan-one-service.md#draft-one-service-refinement"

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


def terra_details(report, mode, parallel):
    domain, integration = report["plan"]["steps"]
    answer = {"approach": "Verify the isolated Wallet transitions.", "tests": "Exercise domain events.",
              "guidanceIssue": None}
    evidence = "A rejected open never queries WalletPort, so port observations cannot count service invocations."
    step = "integration"
    if mode == "terra-owner":
        issue = {"kind": "owner", "question": "Can a Wallet open with zero credit?"}
        reason = f"Owner decision for step {step}. Inspect the private report before continuing."
        error = reason
    elif parallel and mode != "terra-incomplete-guidance":
        issue = {"kind": "assignment", "obligation": "Assert the exact service call and count.", "evidence": evidence,
                 "predecessor": "wallet", "path": "src/main/java/desk/domain/WalletService.java"}
        reason = f"Assignment conflict for step {step}. Inspect the private report and revise the plan."
        error = f"Assignment conflict for step {step}."
    else:
        issue = evidence + " The immutable public suite cannot be adapted to record service calls."
        reason = f"Unresolved guidance for step {step}. Inspect the private report before continuing."
        error = reason
    first = call("detailPlanner", 2)
    last = {**call("detailPlanner", 3, error), "step": step}
    report["calls"][1:] = [first, last]
    for role_call, assignment in zip([first, last], [domain, integration]):
        role_call["guidance"] = {**GUIDANCE, "phase": "detailing", "role": "planner", "scope": assignment["scope"]}
        role_call["requested"] = report["team"]["detailPlanner"]
    failed = {"approach": "Keep command parsing separate.", "tests": "Need a controllable service.",
              "guidanceIssue": issue}
    if mode == "terra-incomplete-guidance":
        answer["tests"] = "INCOMPLETE"
        first["error"] = "Incomplete detail for step wallet (tests)."

    def batch(calls, answers):
        resource = ("b" if calls[0]["step"] == "wallet" else "c") * 64
        return [
            {"event": "reserved", "evidence": {"pending": "detailPlanner", "resource": resource,
                                               "ref": report["ref"], "head": report["head"],
                                               "roles": [{key: entry[key] for key in ("role", "step", "requested")}
                                                         for entry in calls]}},
            {"event": "detailPlanner", "evidence": answers},
        ]

    details = batch([first, last], [answer, failed]) if parallel else (
        batch([first], [answer]) + batch([last], [failed])
    )
    proof = {key: details[-2]["evidence"][key] for key in ("ref", "head", "resource")}
    proof.update(reason=reason, sessions=[{key: entry[key] for key in ("step", "sessionId")}
                                         for entry in ([first, last] if parallel else [last])])
    history = [{"event": "planner", "evidence": [report["plan"]]}, *details,
               {"event": "stopped", "evidence": proof}]
    report.update(phase="blocked", guidanceDigest=None, review=None, stop=reason,
                  history=history, generation=len(history), detailSessions={"wallet": first["sessionId"]})
    if mode == "terra-client-error":
        report.update(phase="detailing", stop="Codex exited unsuccessfully.")
        history.pop()
        history[-1]["evidence"].pop()
        last.update(error=report["stop"], sessionId=None)
        report["generation"] = len(history)


def budget_call(report, role, step, answer=None, error=None):
    entry = {**call(role, len(report["calls"]) + 1, error), "step": step,
             "requested": report["team"][role]}
    report["calls"].append(entry)
    reservation = {"roles": [{key: entry[key] for key in ("role", "step", "requested")}],
                   "pending": role, "step": report["committedSteps"], "head": report["head"], "ref": report["ref"]}
    report["history"] += [
        {"event": "reserved", "evidence": reservation},
        {"event": role, "evidence": [] if answer is None else [answer], "sessionId": entry["sessionId"]},
    ]


def budget_plan(report):
    path = "src/main/java/desk/interfaces/Cli.java"
    report["plan"]["steps"].append(
        {"id": "integration", "files": [path], "scope": [{"files": [path], "subjects": ["code"]}]})
    report.update(calls=[], history=[])
    for role, step in (("planner", None), ("detailPlanner", "wallet"), ("planReviewer", None),
                       ("planner", None), ("detailPlanner", "wallet"), ("detailPlanner", "integration")):
        budget_call(report, role, step)
    # The main stub adds the final plan review settlement.
    budget_call(report, "planReviewer", None)
    report["history"].pop()


def budget_execution(report, mode, target):
    git("commit", "-qm", "Deliver Wallet domain", cwd=target)
    integration_file = report["plan"]["steps"][1]["files"][0]
    path = target / integration_file
    path.write_text(path.read_text() + "\n// Wallet integration draft\n")
    git("add", integration_file, cwd=target)
    report["history"].append({"event": "approve", "evidence": {
        "action": "approve", "actor": "delegated", "ref": report["ref"],
    }})
    blocked = {"summary": "Review the omitted case", "blocking": ["Missing regression case"]}
    passing = {"summary": "Review complete", "blocking": [], "evidenceQuestions": [],
               "risks": [], "subjectIssue": None}
    optional_error = mode == "budget-optional-draft-error"
    if optional_error:
        budget_call(report, "testDrafter", "wallet", error="Model unavailable.")
    for role, answer in (("implementer", None), ("codeReviewer", blocked),
                         ("corrector", None), ("codeReviewer", passing)):
        budget_call(report, role, "wallet", answer)
    head = git("rev-parse", "HEAD", cwd=target)
    tree = git("rev-parse", "HEAD^{tree}", cwd=target)
    report["history"][-2]["evidence"].update(tree=tree, attempt=2)
    step = report["plan"]["steps"][0]
    commit = {"step": "wallet", "parent": report["base"], "tree": tree, "attempt": 2,
              "reviewSession": report["calls"][-1]["sessionId"],
              "guidance": {**GUIDANCE, "role": "runner", "scope": step["scope"]}}
    change = {**commit, "head": head}
    report.update(head=head, committedSteps=1, phase="correcting", changes=[change])
    report["verification"] = [{"argv": argv, "passed": True, "exitCode": 0, "tree": tree, "attempt": 2,
                               "verifiedSuites": [argv[-1]], "durationMs": 1}
                              for argv in report["project"]["checks"]]
    report["history"].append({"event": "reserved", "evidence": {
        "pending": "committing", "step": 0, "head": change["parent"], "ref": report["ref"],
        "tree": tree, "attempt": 2, "roles": [], "commit": commit,
    }})
    if mode != "budget-missing-commit":
        report["history"].append({"event": "committing", "evidence": change})
    if optional_error:
        budget_call(report, "testDrafter", "integration", error="Model unavailable.")
    budget_call(report, "implementer", "integration")
    candidate = git("write-tree", cwd=target)
    for index, argv in enumerate(report["project"]["checks"]):
        gate = {"attempt": 3, "tree": candidate, "argv": argv, "suite": {"id": argv[-1]}}
        report["history"].append({"event": "reserved", "evidence": {
            "pending": "checking", "step": 1, "head": head, "ref": report["ref"],
            "attempt": 3, "tree": candidate, "roles": [], "gate": gate,
        }})
        if index == 0 and mode == "budget-unsettled-check":
            continue
        event = "setup" if index == 0 and mode == "budget-unrelated-check-settlement" else "checking"
        request = {**gate, "attempt": 2} if index == 0 and mode == "budget-unrelated-check-receipt" else gate
        report["history"].append({"event": event, "evidence": {
            "request": request, "argv": argv, "passed": True, "exit": 0, "durationMs": 1,
        }})
    role_stop = {"budget-model-error": "Model unavailable.", "budget-model-timeout": "Codex exec timed out.",
                 "budget-model-output": "Invalid role output. Inspect the scope and response format."}.get(mode)
    last_role = "planReviewer" if mode == "budget-wrong-role" else "finalReviewer"
    last_step = "wallet" if mode == "budget-wrong-step" else "integration"
    call_error = "Model unavailable." if mode == "budget-mislabeled-model-error" else role_stop
    budget_call(report, last_role, last_step, blocked if call_error is None else None, call_error)
    report["stop"] = role_stop or EXECUTION_RESERVE
    if role_stop is not None:
        report["phase"] = "code-review"
    elif mode != "budget-text-only":
        diagnosis = {"kind": "execution-call-budget", "reason": EXECUTION_RESERVE, "step": "integration",
                     "phase": "correcting", "limit": report["project"]["maxCalls"], "used": len(report["calls"]),
                     "minimumRemaining": 2, "shortfall": 1}
        if mode == "budget-arithmetic":
            diagnosis.update(minimumRemaining=3, shortfall=2)
        if mode == "budget-wrong-cursor":
            report["committedSteps"] = 0
            diagnosis.update(step="wallet", minimumRemaining=4, shortfall=3)
        report.update(executionBudgetStop=diagnosis)
        if mode != "budget-evidence-only":
            report["history"].append({"event": "stopped", "evidence": {
                **diagnosis, "ref": report["ref"], "head": report["head"],
            }})
    report["generation"] = len(report["history"])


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
        if mode.startswith("budget-") and mode != "budget-block":
            budget_plan(report)
        if mode.startswith(("single-", "terra-")):
            path = "src/main/java/desk/interfaces/Cli.java"
            report["plan"]["steps"].append(
                {"id": "integration", "files": [path], "scope": [{"files": [path], "subjects": ["code"]}]},
            )
        if mode.startswith("terra-"):
            terra_details(report, mode, recipe["parallel"] == 2)
        if mode.startswith("single-"):
            for role_call, phase in zip(report["calls"], ("planning", "plan-review")):
                role_call["guidance"] = {**GUIDANCE, "phase": phase, "role": role_call["role"]}
                if mode != "single-missing-complete":
                    role_call["guidance"]["completePlan"] = True
                if mode != "single-missing-refinement":
                    role_call["guidance"]["selected"] = [*GUIDANCE["selected"],
                                                          {**GUIDANCE["selected"][0], "source": REFINEMENT}]
            if mode != "single-no-map":
                report["detailSessions"] = {} if mode != "single-invalid-map" else {"integration": "unexpected"}
            if mode != "single-stale-scope":
                report["calls"][-1]["guidance"]["scope"] = [
                    group for step in report["plan"]["steps"] for group in step["scope"]
                ]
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
            if mode.startswith("budget-"):
                report["calls"].pop()
                budget_execution(report, mode, target)
            elif mode == "settled-timeout":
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
            if report["phase"] == "correcting":
                if mode == "budget-missing-report":
                    return 1
                if mode == "budget-generation":
                    report["generation"] -= 1
                if mode == "budget-count":
                    report["history"][-3]["evidence"]["roles"].clear()
                if mode == "budget-wrong-team":
                    requested = {"model": "unexpected", "effort": "low"}
                    report["calls"][-1]["requested"] = requested
                    report["history"][-3]["evidence"]["roles"][0]["requested"] = requested
                if mode == "budget-stop-conflict":
                    report["stop"] = "Model unavailable."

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
            if mode == "terra-wrong-step":
                report["calls"][-1]["step"] = "wallet"
            if mode == "terra-wrong-stop":
                report["history"][-1]["evidence"] = "A different stop."
            if mode == "terra-missing-answer":
                report["history"][-2]["evidence"].pop()
            if mode == "terra-invalid-issue":
                report["history"][-2]["evidence"][-1]["guidanceIssue"].pop("obligation")
            if mode == "terra-missing-target":
                report["history"][-2]["evidence"][-1]["guidanceIssue"].update(path=None, predecessor=None)
            if mode == "terra-wrong-target":
                report["history"][-2]["evidence"][-1]["guidanceIssue"].update(path=None, predecessor="integration")
            if mode == "terra-unsafe-target":
                report["history"][-2]["evidence"][-1]["guidanceIssue"]["path"] = "../WalletService.java"
            if mode in ("terra-target-space", "terra-target-alias"):
                path = "src/test/unsafe name.java" if mode == "terra-target-space" else "src/test/tool./A.java"
                report["history"][-2]["evidence"][-1]["guidanceIssue"]["path"] = path
            if mode == "single-stale-session":
                report["calls"][-1]["sessionId"] = "unrelated-review"
            if mode == "terra-wrong-session":
                report["calls"][-1]["sessionId"] = "different-session"
            if mode == "terra-no-proof":
                report["history"][-1]["evidence"] = report["stop"]
            if mode == "terra-forged-fallback":
                report["history"][-2]["event"] = "unrecognized"
                report["history"][-1]["evidence"] = report["stop"]
            if mode in ("terra-wrong-ref", "terra-wrong-head", "terra-wrong-resource"):
                field = mode.removeprefix("terra-wrong-")
                report["history"][-3]["evidence"][field] = "f" * (40 if field == "head" else 64)
            if mode == "terra-wrong-base":
                report["history"][-3]["evidence"]["head"] = report["history"][-1]["evidence"]["head"] = "c" * 40
            if mode == "terra-mixed-invalid":
                report["calls"][-2]["error"] = "Invalid role output. Inspect the scope and response format."
                report["history"][-2]["evidence"].pop(0)
            report["reservedCalls"] = report["callCount"] = len(report["calls"])
            print(json.dumps(report))
            return 0
        else:
            raise AssertionError(f"Unexpected invocation: {action}")

    if action in ("plan", "revise") and (report["phase"] in ("reviewed", "questions")
                                         or (report["phase"] == "blocked" and report["guidanceDigest"] is not None)):
        role = report["calls"][-1]["role"]
        answer = report["plan"] if role == "planner" else report["review"]
        if mode.startswith("single-"):
            report["history"] = [{"event": "planner", "sessionId": report["calls"][0]["sessionId"],
                                  "evidence": [report["plan"]]}]
        report.setdefault("history", []).append({"event": role, "evidence": [answer],
                                                "sessionId": report["calls"][-1]["sessionId"]})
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
