"""Run a frozen Wallet experiment variant through the ai-runner task CLI."""

from dataclasses import dataclass, replace
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import time

from domain.experiment_planning import valid_questions
from infrastructure.comparison_project import (
    Binding, SCOPE, _directory_identity, _editable, _location, _regular_file, _safe_path, _verify_binding,
)
from infrastructure.delivery_project import git


PHASES = {"planner": "planning", "detailPlanner": "detailing", "planReviewer": "plan-review",
          "implementer": "implementing", "corrector": "correcting", "codeReviewer": "code-review",
          "finalReviewer": "code-review", "testDrafter": "implementing", "subjectDrafter": "committing"}
TASK_ID = re.compile(r"[0-9a-f]{12}")
PLAN_REF = re.compile(r"[0-9a-f]{64}")
GUIDANCE_DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
REVISION = re.compile(r"[0-9a-f]{40}")
STEP_ID = re.compile(r"[A-Za-z0-9_-]{1,32}")
REPORT_SECONDS = 10
PLANNING_FIELDS = ("phase", "pending", "approval", "head", "stop", "callCount", "reservedCalls")
PLANNING_BINDING = ("ref", "guidanceDigest", "plan", "review")
ROLE_ACTIONS = {"plan", "revise", "execute"}
SETTLED_PLANNING_STOPS = {"needs_decision", "blocked", "budget-exhausted", "budget-unverified"}
DETAIL_STOPS = {"assignment": "Assignment conflict", "guidance": "Unresolved guidance", "owner": "Owner decision"}
EXECUTION_BUDGET_REASON = "Reserved call budget required for remaining mandatory roles."
EXECUTION_STOP_FIELDS = (*PLANNING_FIELDS, "generation", "committedSteps", "changes", "executionBudgetStop")
COMPLETE_PLAN_REFINEMENT = "distribution:skills/define-task/references/plan-one-service.md#draft-one-service-refinement"


@dataclass(frozen=True)
class Invocation:
    code: int | None = None
    data: dict | None = None
    stop: str | None = None
    uncertain: bool = False


@dataclass(frozen=True)
class TaskDispatch:
    stage: str = "preflight"
    current: Invocation = Invocation(stop="error")
    task_id: str | None = None
    instructions: tuple[str, ...] = ()
    prior_refs: tuple[str, ...] = ()
    pinned_plan: dict | None = None
    planning_report: dict | None = None
    diagnosis: dict | None = None
    executed: bool = False


def _invoke(command, action, args, evidence, project, env, deadline, label):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        return Invocation(stop="timeout")
    stdout = evidence / f"{label}.stdout.json"
    stderr = evidence / f"{label}.stderr.log"
    with stdout.open("xb") as out, stderr.open("xb") as err:
        try:
            process = subprocess.Popen(
                [*command, action, *args], cwd=project, env=env, stdin=subprocess.DEVNULL,
                stdout=out, stderr=err, start_new_session=True,
            )
        except OSError:
            return Invocation(stop="error")
        try:
            code = process.wait(timeout=max(0, deadline - time.monotonic()))
        except (subprocess.TimeoutExpired, KeyboardInterrupt) as error:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait()
            # Task roles and checks have their own process groups.
            stop = "interrupted" if isinstance(error, KeyboardInterrupt) else "timeout"
            return Invocation(stop=stop, uncertain=action in ROLE_ACTIONS)
    try:
        data = json.loads(stdout.read_text(encoding="utf-8"))
    except (UnicodeError, ValueError):
        data = None
    if code < 0:
        return Invocation(code, stop="interrupted", uncertain=action in ROLE_ACTIONS)
    return Invocation(code, data if isinstance(data, dict) else None)


def _verify_source(binding):
    _verify_binding(binding)
    if (git(binding.project, "rev-parse", "HEAD").decode().strip() != binding.base
            or git(binding.project, "status", "--porcelain", "-z", "--untracked-files=all")):
        raise ValueError("The starter is no longer clean at the frozen revision")


def _task_id(store):
    path = store / "project-tasks"
    if not path.exists():
        return None
    _directory_identity(path)
    entries = [entry for entry in path.iterdir() if TASK_ID.fullmatch(entry.name)]
    if len(entries) != 1:
        return None
    _directory_identity(entries[0])
    return entries[0].name


def _matches(data, variant, binding, dispatch):
    return (
        data is not None
        and data.get("version") == 2
        and not ({"queue", "legacyQueue"} & data.keys())
        and data.get("id") == dispatch.task_id
        and data.get("repo") == str(binding.project)
        and data.get("base") == binding.base
        and data.get("launcher") == variant["launcher"]
        and data.get("request") == variant["prompt"]
        and data.get("instructions") == list(dispatch.instructions)
        and _counter(data.get("revision")) == len(dispatch.instructions) + 1
        and data.get("project") == variant["task_settings"]["project"]
        and data.get("team") == variant["task_settings"]["team"]
        and isinstance(data.get("ref"), str)
        and PLAN_REF.fullmatch(data["ref"]) is not None
        and data["ref"] not in dispatch.prior_refs
        and (dispatch.pinned_plan is None
             or all(key in data and data[key] == value for key, value in dispatch.pinned_plan.items()))
    )


def _planning_phase(data, binding):
    if (data.get("pending", True) is not None or data.get("approval", True) is not None
            or data.get("head") != binding.base):
        return None
    phase = data.get("phase")
    plan, review = data.get("plan"), data.get("review")
    if review is not None and not isinstance(review, dict):
        return None
    # Older task snapshots have only blocking findings and risks.
    blocking = review.get("blocking") if review is not None else []
    evidence = (review or {}).get("missingEvidence", [])
    questions = (review or {}).get("questions", [])
    if any(items != [] and not valid_questions(items) for items in (blocking, evidence, questions)):
        return None
    # A budget stop can precede even the first planner or the next automatic redraft.
    if phase == "blocked" and _observed_text(data.get("stop")) and (
        review is None or (data.get("guidanceDigest") is None and not questions and (blocking or evidence))
    ):
        return "runner-blocked"
    if not isinstance(plan, dict):
        return None
    if (phase == "questions" and data.get("stop", True) is None and data.get("guidanceDigest") is None
            and _observed_text(plan.get("summary"))
            and isinstance(plan.get("criteria"), list) and isinstance(plan.get("steps"), list)
            and valid_questions(plan.get("questions"))):
        # An automatic redraft can retain the previous request for changes or evidence.
        return phase if review is None or (not questions and (blocking or evidence)) else None
    if not _reviewed(data):
        return None
    if questions:
        return phase if phase == "questions" and data.get("stop", True) is None else None
    if blocking or evidence:
        return phase if phase == "blocked" else None
    return phase if phase == "reviewed" and data.get("stop", True) is None else None


def _reviewed(data):
    guidance = data.get("guidanceDigest")
    if not isinstance(guidance, str) or not GUIDANCE_DIGEST.fullmatch(guidance):
        return False
    plan, review = data.get("plan"), data.get("review")
    if (not isinstance(review, dict) or plan.get("questions") != []
            or not isinstance(plan.get("criteria"), list) or not plan["criteria"]):
        return False
    steps = plan.get("steps")
    if not isinstance(steps, list) or not steps:
        return False
    protected = {name.lower() for name in SCOPE["immutable"]}
    step_ids = set()
    for step in steps:
        if not isinstance(step, dict) or not isinstance(step.get("id"), str) or step["id"] in step_ids:
            return False
        step_ids.add(step["id"])
        files, scope = step.get("files"), step.get("scope")
        if (not isinstance(files, list) or not files or not isinstance(scope, list)
                or any(not isinstance(group, dict) or not isinstance(group.get("files"), list) for group in scope)):
            return False
        if any(not isinstance(name, str) or not _safe_path(name) or not _editable(name)
               or name.lower() in protected for name in files):
            return False
        declared = [name for group in scope for name in group["files"]]
        if any(not isinstance(name, str) for name in declared) or sorted(files) != sorted(declared):
            return False
    return True


def _guidance(call, launcher, base):
    guidance = call.get("guidance")
    if not isinstance(guidance, dict) or not isinstance(guidance.get("selected"), list) or not guidance["selected"]:
        return False
    for field in ("digest", "templateDigest", "deliveredDigest"):
        if not GUIDANCE_DIGEST.fullmatch(_observed_text(guidance.get(field)) or ""):
            return False
    revisions = {"distribution": launcher["revision"], "project": base}
    for part in guidance["selected"]:
        if not isinstance(part, dict):
            return False
        prefix = (_observed_text(part.get("source")) or "").split(":", 1)[0]
        if prefix not in revisions or part.get("revision") != revisions[prefix]:
            return False
        if any(not GUIDANCE_DIGEST.fullmatch(_observed_text(part.get(field)) or "")
               for field in ("digest", "excerptDigest")):
            return False
    return True


def _extends_calls(report, previous):
    if previous is None:
        return True
    calls = report.get("calls")
    earlier = previous["calls"]
    return isinstance(calls, list) and calls[:len(earlier)] == earlier


def _planning_call(report, call, role, step=None, *, mapped):
    return (isinstance(call, dict) and call.get("role") == role and call.get("step") == step
            and _observed_text(call.get("sessionId")) and call.get("requested") == report["team"][role]
            and _guidance(call, report["launcher"], report["base"])
            and (not mapped or (call["guidance"].get("phase") == PHASES[role]
                                and call["guidance"].get("role") == ("planner" if step else role))))


def _revision_budget(report):
    if report["callCount"] >= report["project"]["maxCalls"]:
        return "budget-exhausted"
    limit = report["project"].get("maxTokens")
    if limit is not None:
        totals = report.get("totals")
        if not isinstance(totals, dict) or any(_counter(totals.get(k)) is None for k in ("inputTokens", "outputTokens")):
            return "budget-unverified"
        if totals["inputTokens"] + totals["outputTokens"] >= limit:
            return "budget-exhausted"
    return None


def _confirmed_stop(report, previous, generation):
    history = report.get("history")
    earlier = [] if previous is None else previous.get("history")
    if (not isinstance(history, list) or not isinstance(earlier, list)
            or len(history) <= len(earlier) or history[:len(earlier)] != earlier
            or any(not isinstance(row, dict) for row in history)
            or _counter(generation) != len(history) or _counter(report.get("generation")) != len(history)):
        return None
    last = history[-1]
    reason = report["stop"]
    evidence = last.get("evidence")
    if last.get("event") == "infeasible" and evidence == reason:
        return {"kind": "preflight", "reason": reason, "steps": []}
    if last.get("event") != "stopped":
        return None
    if evidence == reason and "Insufficient call budget." in reason:
        return {"kind": "budget", "reason": reason, "steps": []}
    if isinstance(evidence, dict) and len(history) >= 3 and history[-2].get("event") == "detailPlanner":
        return _detail_stop(report, evidence)
    return None


def _assignment_path(path):
    return (isinstance(path, str) and re.fullmatch(r"[A-Za-z0-9._/-]+", path)
            and _safe_path(path) and not any(part.endswith(".") for part in path.split("/")))


def _detail_issue(answer, preceding_steps):
    if (not isinstance(answer, dict) or set(answer) != {"approach", "tests", "guidanceIssue"}
            or any(not isinstance(answer[field], str) for field in ("approach", "tests"))):
        return None
    issue = answer["guidanceIssue"]
    if issue is None:
        return "none"
    if _observed_text(issue):
        return "guidance"
    if (isinstance(issue, dict) and set(issue) == {"kind", "obligation", "evidence", "predecessor", "path"}
            and issue["kind"] == "assignment" and all(_observed_text(issue[key]) for key in ("obligation", "evidence"))):
        predecessor, path = issue["predecessor"], issue["path"]
        if (predecessor is not None or path is not None) and (
            predecessor is None or _observed_text(predecessor) in preceding_steps
        ) and (path is None or _assignment_path(path)):
            return "assignment"
    if (isinstance(issue, dict) and set(issue) == {"kind", "question"} and issue["kind"] == "owner"
            and _observed_text(issue["question"])):
        return "owner"
    return None


def _detail_call_outcome(call):
    error, step = call.get("error"), call["step"]
    if error is None and "error" in call:
        return "none"
    if _observed_text(error):
        if error.startswith(f"Incomplete detail for step {step} ("):
            return "detail-repair"
        for kind, label in DETAIL_STOPS.items():
            if error.startswith(f"{label} for step {step}."):
                return kind
    return "client"


def _detail_stop(report, evidence):
    """Prove the failed detail belongs to the final settled reservation and exact assignment."""
    history = report["history"]
    if (report["review"] is not None or not isinstance(report["plan"], dict)
            or not isinstance(report["plan"].get("steps"), list)):
        return None
    reserved, detail, _ = history[-3:]
    booking = reserved.get("evidence") if reserved.get("event") == "reserved" else None
    if not isinstance(booking, dict) or booking.get("pending") != "detailPlanner":
        return None
    if (booking.get("head") != report["head"] or booking["head"] != report["base"]
            or any(not PLAN_REF.fullmatch(_observed_text(booking.get(key)) or "") for key in ("ref", "resource"))):
        return None
    roles, answers = booking.get("roles"), detail.get("evidence")
    if (not isinstance(roles, list) or not roles or not isinstance(answers, list)
            or len(roles) > min(report["project"]["parallel"], len(report["calls"]))):
        return None
    calls = report["calls"][-len(roles):]
    bindings = {key: booking[key] for key in ("ref", "head", "resource")}
    sessions = [{key: call.get(key) for key in ("step", "sessionId")} for call in calls]
    if evidence != {**bindings, "reason": report["stop"], "sessions": sessions}:
        return None
    steps = report["plan"]["steps"]
    if any(not isinstance(step, dict) or not STEP_ID.fullmatch(_observed_text(step.get("id")) or "") for step in steps):
        return None
    ordered = [step["id"] for step in steps]
    by_id = dict(zip(ordered, steps))
    if len(by_id) != len(steps):
        return None
    for role, call in zip(roles, calls):
        step = by_id.get(_observed_text(call.get("step")))
        if (role != {key: call.get(key) for key in ("role", "step", "requested")}
                or step is None or not _planning_call(report, call, "detailPlanner", step["id"], mapped=True)
                or not isinstance(step.get("scope"), list) or not step["scope"]
                or call["guidance"].get("scope") != step["scope"]):
            return None
    if len({call["step"] for call in calls}) != len(calls):
        return None
    outcomes = [_detail_call_outcome(call) for call in calls]
    failed = [call["step"] for call, outcome in zip(calls, outcomes) if outcome != "none"]
    if not failed or not any(step in report["stop"] for step in failed):
        return None
    # A repair can exhaust its opportunity without a valid replacement answer.
    exhausted_repair = (report["stop"].startswith("Incomplete detail for step ")
                        and report["stop"].endswith("Repair failed. Revise the plan."))
    if "client" in outcomes:
        if not exhausted_repair or any(outcome in DETAIL_STOPS for outcome in outcomes):
            return None
        return {"kind": "detail-repair", "reason": report["stop"], "steps": failed}
    if len(answers) != len(calls):
        return None
    for answer, call, outcome in zip(answers, calls, outcomes):
        preceding = set(ordered[:ordered.index(call["step"])])
        issue = _detail_issue(answer, preceding)
        if issue != outcome and not (outcome == "detail-repair" and issue in ("none", "guidance")):
            return None
    kind = next(name for name in ("owner", "guidance", "detail-repair", "assignment") if name in outcomes)
    return {"kind": kind, "reason": report["stop"], "steps": failed}


def _planning_sessions_match(report, calls):
    history = report.get("history")
    if not isinstance(history, list) or not all(isinstance(row, dict) for row in history):
        return False
    roles = ("planner", "planReviewer")
    observed = [(row["event"], row.get("sessionId")) for row in history if row.get("event") in roles]
    return observed == [(call["role"], call["sessionId"]) for call in calls if call["role"] in roles]


def _planning_receipts(report, previous, *, runner_stop=False):
    calls = report.get("calls")
    if (not isinstance(calls, list) or not _extends_calls(report, previous)
            or _counter(report.get("reservedCalls")) != len(calls)
            or _counter(report.get("callCount")) != len(calls) or len(calls) > report["project"]["maxCalls"]):
        return False
    project = report["project"]
    mode = project.get("planningMode", "detailed")
    mapped = "detailSessions" in report
    current_recipe = "editPolicy" in project or "planningMode" in project
    if mode not in ("detailed", "single") or (current_recipe and not mapped):
        return False
    if mapped and not isinstance(report["detailSessions"], dict):
        return False
    seen = set()
    for call in calls:
        session = _observed_text(call.get("sessionId")) if isinstance(call, dict) else None
        if session is None or session in seen or call.get("role") not in ("planner", "detailPlanner", "planReviewer"):
            return False
        guidance = call.get("guidance")
        if mode == "single":
            role = call["role"]
            if (role == "detailPlanner" or not _planning_call(report, call, role, mapped=True)
                    or guidance.get("completePlan") is not True
                    or not any(part["source"] == COMPLETE_PLAN_REFINEMENT for part in guidance["selected"])):
                return False
        elif isinstance(guidance, dict) and "completePlan" in guidance:
            return False
        seen.add(session)
    if mode == "single" and report["detailSessions"]:
        return False
    if current_recipe and not _planning_sessions_match(report, calls):
        return False
    if runner_stop:
        return True
    # Only automatic revisions within one owner instruction can reuse details.
    if previous is not None:
        calls = calls[len(previous["calls"]):]
    if not calls:
        return False

    def successful(call, role, step=None):
        return (_planning_call(report, call, role, step, mapped=mapped) and call.get("error", True) is None)

    # A session receipt identifies the role. Its settled answer must match the checkpoint.
    history = report.get("history")
    if not isinstance(history, list) or not history or not isinstance(history[-1], dict):
        return False
    role = "planner" if report["plan"]["questions"] else "planReviewer"
    answer = report["plan"] if role == "planner" else report["review"]
    if history[-1].get("event") != role or history[-1].get("evidence") != [answer]:
        return False
    if role == "planner":
        return successful(calls[-1], "planner") and (
            report["review"] is None or (len(calls) >= 2 and successful(calls[-2], "planReviewer"))
        )
    steps = report["plan"]["steps"]
    detailed_steps = steps if mode == "detailed" and len(steps) > 1 else []
    if not mapped:
        expected = [("planner", None), *(("detailPlanner", step["id"]) for step in detailed_steps),
                    ("planReviewer", None)]
        last = calls[-len(expected):]
        return len(last) == len(expected) and all(successful(call, *pair) for call, pair in zip(last, expected))

    detail_sessions = report["detailSessions"]
    if (detail_sessions.keys() != {step["id"] for step in detailed_steps}
            or any(not _observed_text(session) for session in detail_sessions.values())):
        return False

    # Only detail attempts can separate the latest planner from the final review.
    planner = next((call for call in reversed(calls[:-1]) if call.get("role") != "detailPlanner"), None)
    if (not successful(calls[0], "planner") or not successful(planner, "planner")
            or not successful(calls[-1], "planReviewer")):
        return False
    if current_recipe and calls[-1]["guidance"].get("scope") != [
        group for step in steps for group in step["scope"]
    ]:
        return False

    # The latest attempt for each step must be the one accepted by the runner.
    receipts = {_observed_text(call.get("step")): call for call in calls if call.get("role") == "detailPlanner"}
    for step in detailed_steps:
        receipt = receipts.get(step["id"])
        if (not successful(receipt, "detailPlanner", step["id"])
                or receipt["sessionId"] != detail_sessions[step["id"]]
                or receipt["guidance"].get("scope") != step["scope"]):
            return False
    return True


def _delivery_receipts(report, *, partial=False):
    steps = report["plan"]["steps"]
    count = _counter(report.get("committedSteps"))
    changes = report.get("changes")
    if (count is None or count > len(steps) or (not partial and count != len(steps))
            or not isinstance(changes, list) or len(changes) != count or not isinstance(report.get("calls"), list)
            or not isinstance(report.get("verification"), list)):
        return False
    suites = report["project"]["environment"]["suites"]
    commands = report["project"]["checks"]
    calls = {call["sessionId"]: call for call in report["calls"]
             if isinstance(call, dict) and _observed_text(call.get("sessionId"))}
    parent = report["base"]
    for index, (step, change) in enumerate(zip(steps, changes)):
        if not isinstance(change, dict) or change.get("step") != step["id"] or change.get("parent") != parent:
            return False
        head, tree, attempt = change.get("head"), change.get("tree"), change.get("attempt")
        if (not REVISION.fullmatch(_observed_text(head) or "") or not REVISION.fullmatch(_observed_text(tree) or "")
                or _counter(attempt) is None or not _guidance(change, report["launcher"], report["base"])
                or change["guidance"].get("role") != "runner" or change["guidance"].get("scope") != step["scope"]):
            return False
        review = calls.get(_observed_text(change.get("reviewSession")), {})
        role = "finalReviewer" if index == len(steps) - 1 else "codeReviewer"
        if (review.get("role") != role or review.get("step") != step["id"] or review.get("error", True) is not None
                or review.get("requested") != report["team"][role]
                or not _guidance(review, report["launcher"], report["base"])):
            return False
        checks = [check for check in report["verification"] if isinstance(check, dict)
                  and check.get("tree") == tree and check.get("attempt") == attempt]
        if (len(checks) != len(suites)
                or any(check.get("argv") != command or check.get("passed") is not True
                       or check.get("exitCode") != 0 or check.get("verifiedSuites") != [suite["id"]]
                       for check, suite, command in zip(checks, suites, commands))):
            return False
        parent = head
    return parent == report["head"]


def _detail_activity(report):
    details = [call for call in report.get("calls", []) if isinstance(call, dict) and call.get("role") == "detailPlanner"]
    windows = []
    for call in details:
        start, duration = _counter(call.get("started")), _counter(call.get("durationMs"))
        if start is not None and duration is not None:
            windows.append((start, start + duration))
    if len(windows) < 2:
        return {"calls": len(details), "overlap": None}
    overlap = max((min(a[1], b[1]) - max(a[0], b[0])
                   for i, a in enumerate(windows) for b in windows[i + 1:]), default=0)
    return {"calls": len(details), "overlap": overlap > 0}


def _linked_binding(source, store, task_id, data):
    """Pin the designated runner worktree to the original repository and reported branch tip."""
    _verify_source(source)
    project = store / "project-tasks" / task_id / "worktree"
    branch = f"ai-runner/task-{task_id}"
    revision = data.get("head")
    if (data.get("worktree") != str(project) or data.get("branch") != branch
            or not isinstance(revision, str) or not REVISION.fullmatch(revision)):
        raise ValueError("Task target does not match the designated worktree")
    project_identity = _directory_identity(project)
    marker = project / ".git"
    route = _regular_file(marker)
    if not route.startswith(b"gitdir: ") or not route.endswith(b"\n"):
        raise ValueError("Missing linked-worktree routing")
    metadata = Path(os.fsdecode(route[len(b"gitdir: "):-1]))
    if metadata.parent != source.common_dir / "worktrees":
        raise ValueError("Linked worktree routes outside the original repository")
    metadata_identity = _directory_identity(metadata)
    gitdir, commondir, head = (_regular_file(metadata / name) for name in ("gitdir", "commondir", "HEAD"))
    if (gitdir != os.fsencode(marker) + b"\n"
            or commondir != b"../..\n"
            or _location(project) != (project, metadata, source.common_dir)):
        raise ValueError("Linked worktree routing does not match its parent repository")
    head_ref = f"refs/heads/{branch}"
    if (head != f"ref: {head_ref}\n".encode()
            or git(project, "rev-parse", "--verify", "HEAD^{commit}").decode().strip() != revision):
        raise ValueError("Linked worktree differs from the reported branch or revision")
    git(project, "merge-base", "--is-ancestor", source.base, revision)
    routes = ((marker, route), (metadata / "commondir", commondir),
              (metadata / "gitdir", gitdir), (metadata / "HEAD", head))
    result = Binding(
        project, source.base, source.tree, source.starter, metadata, source.common_dir,
        (project_identity, metadata_identity, source.directories[-1]),
        (*source.routing_files, *routes),
    )
    _verify_binding(result)
    return result


def _counter(value):
    return value if type(value) is int and value >= 0 else None


def _observed_text(value):
    return value if isinstance(value, str) and value else None


def _sessions(report, expected_team):
    calls = report.get("calls")
    if not isinstance(calls, list):
        return [], False
    complete = (report.get("pending", True) is None
                and report.get("reservedCalls") == _counter(report.get("callCount")) == len(calls))
    sessions, seen = [], set()
    for call in calls:
        if not isinstance(call, dict):
            complete = False
            continue
        role = _observed_text(call.get("role"))
        session = _observed_text(call.get("sessionId"))
        usage = call.get("usage")
        usage = usage if isinstance(usage, dict) else {}
        inputs = _counter(usage.get("inputTokens"))
        cached = _counter(usage.get("cachedInputTokens"))
        outputs = _counter(usage.get("outputTokens"))
        reasoning = _counter(usage.get("reasoningOutputTokens"))
        if cached is not None and (inputs is None or cached > inputs):
            cached = None
        if reasoning is not None and (outputs is None or reasoning > outputs):
            reasoning = None
        if session is not None and session in seen:
            # One launch produced an ambiguous session. Preserve the call without duplicating usage.
            inputs = cached = outputs = reasoning = None
        seen.add(session)
        if (role not in expected_team or call.get("requested") != expected_team[role]
                or session is None or None in (inputs, cached, outputs)):
            complete = False
        duration = _counter(call.get("durationMs"))
        observed = {key: _observed_text(call.get(field)) for key, field in (
            ("model", "actualModel"), ("effort", "actualEffort"), ("service_tier", "actualServiceTier"),
            ("provider", "actualProvider"),
        )}
        sessions.append({
            "phase": PHASES.get(role, "unknown"), "role": role or "unknown", "session": session, "observed": observed,
            "step": _observed_text(call.get("step")),
            "input": inputs, "cached_input": cached, "output": outputs, "reasoning": reasoning,
            "seconds": None if duration is None else duration / 1000, "responses": _counter(call.get("responseCount")),
            "error": _observed_text(call.get("error")),
        })
    return sessions, complete


def _stop(invocation, checkpoint):
    if invocation.stop:
        return invocation.stop
    stop = checkpoint.get("stop")
    if stop == "Codex exec timed out.":
        return "timeout"
    if stop in ("Codex exec returned invalid output.", "Invalid role output. Inspect the scope and response format."):
        return "no-output"
    if invocation.data is None and invocation.code == 0:
        return "no-output"
    return "error"


def _execution_shortfall(report, used):
    project = report["project"]
    steps = report["plan"]["steps"]
    cursor = _counter(report.get("committedSteps"))
    limit = _counter(project.get("maxCalls"))
    if cursor is None or cursor >= len(steps) or limit is None or used > limit:
        return None
    subject = project.get("commitSubject", "title")
    phase = report["phase"]
    if phase == "code-review":
        current = 1
    elif phase == "subject-draft" and subject == "draft":
        current = 2
    elif phase in ("implementing", "correcting"):
        current = 2 + (subject == "draft")
    else:
        return None
    minimum = current + (len(steps) - cursor - 1) * (2 + (subject == "draft"))
    shortfall = used + minimum - limit
    step = steps[cursor]["id"]
    if shortfall <= 0 or not STEP_ID.fullmatch(step):
        return None
    return {"kind": "execution-call-budget", "reason": EXECUTION_BUDGET_REASON, "step": step,
            "phase": phase, "limit": limit, "used": used, "minimumRemaining": minimum, "shortfall": shortfall}


def _execution_starts(report, planning):
    history, calls = report.get("history"), report.get("calls")
    earlier = planning["history"]
    if (not isinstance(history, list) or not all(isinstance(row, dict) for row in history)
            or history[:len(earlier)] != earlier or _counter(report.get("generation")) != len(history)
            or not isinstance(calls, list) or not _extends_calls(report, planning)
            or _counter(report.get("callCount")) != len(calls) or _counter(report.get("reservedCalls")) != len(calls)):
        return None
    roles = []
    for row in history:
        if row.get("event") == "reserved":
            evidence = row.get("evidence")
            requests = evidence.get("roles") if isinstance(evidence, dict) else None
            if not isinstance(requests, list):
                return None
            roles.extend(requests)
    if (len(roles) != len(calls)
            or any(not isinstance(call, dict) or _observed_text(call.get("role")) not in PHASES or
                   {key: call.get(key) for key in ("role", "step", "requested")} != role
                   for call, role in zip(calls, roles))):
        return None
    return len(calls)


def _execution_role_matches(role, step, reviewer, report):
    name = _observed_text(role.get("role"))
    allowed = {"implementer", "corrector", reviewer}
    if report["project"].get("testDraft") is True:
        allowed.add("testDrafter")
    if report["project"].get("commitSubject") in ("draft", "draft-or-title"):
        allowed.add("subjectDrafter")
    return name in allowed and role.get("step") == step and role.get("requested") == report["team"][name]


def _execution_journal_matches(report, planning):
    rows = report["history"][len(planning["history"]):-1]
    ref = report["ref"]
    if (not rows or rows[0].get("event") != "approve"
            or rows[0].get("evidence") != {"action": "approve", "actor": "delegated", "ref": ref}):
        return False
    steps, changes = report["plan"]["steps"], report["changes"]
    head, cursor, call_index = report["base"], 0, len(planning["calls"])
    last_review = None
    for index, row in enumerate(rows[1:], start=1):
        if row.get("event") == "reserved":
            evidence = row["evidence"]
            if (_counter(evidence.get("step")) != cursor or evidence.get("head") != head or evidence.get("ref") != ref
                    or cursor >= len(steps) or index + 1 == len(rows)):
                return False
            pending, settled = evidence.get("pending"), rows[index + 1]
            if settled.get("event") != pending:
                return False
            roles = evidence["roles"]
            if not roles:
                if pending not in ("approved", "setup", "staging", "checking", "committing"):
                    return False
                if pending in ("setup", "checking"):
                    gate, receipt = evidence.get("gate"), settled.get("evidence")
                    if not isinstance(gate, dict) or not isinstance(receipt, dict) or receipt.get("request") != gate:
                        return False
                continue
            reviewer = "finalReviewer" if cursor + 1 == len(steps) else "codeReviewer"
            name = roles[0]["role"]
            if (len(roles) != 1 or pending != name
                    or not _execution_role_matches(roles[0], steps[cursor]["id"], reviewer, report)):
                return False
            call = report["calls"][call_index]
            # The runner continues after failed optional drafts via the approved fallback.
            optional = name == "testDrafter" or (
                name == "subjectDrafter" and report["project"].get("commitSubject") == "draft-or-title"
            )
            error = call.get("error")
            if "error" not in call or (error is not None and (not optional or not _observed_text(error))):
                return False
            last_review = None
            verdicts = settled.get("evidence")
            if (name == reviewer and isinstance(verdicts, list) and len(verdicts) == 1
                    and isinstance(verdicts[0], dict) and verdicts[0].get("blocking") == []
                    and verdicts[0].get("evidenceQuestions", []) == [] and verdicts[0].get("subjectIssue") is None):
                last_review = (call.get("sessionId"), evidence.get("tree"), _counter(evidence.get("attempt")))
            call_index += 1
        elif row.get("event") == "committing":
            if cursor >= len(changes) or rows[index - 1].get("event") != "reserved":
                return False
            change, reservation = changes[cursor], rows[index - 1]["evidence"]
            commit = {key: value for key, value in change.items() if key != "head"}
            if (row.get("evidence") != change or reservation.get("pending") != "committing"
                    or reservation.get("commit") != commit or reservation.get("roles") != []
                    or last_review != (change["reviewSession"], change["tree"], change["attempt"])):
                return False
            head, cursor = change["head"], cursor + 1
            last_review = None
    return cursor == len(changes) and head == report["head"] and call_index == len(report["calls"])


def _committed_execution_prefix(report, target):
    if not _delivery_receipts(report, partial=True):
        return False
    expected = [f"{change['head']} {change['parent']} {change['tree']}" for change in report["changes"]]
    try:
        observed = git(target.project, "log", "--reverse", "--format=%H %P %T",
                       f"{report['base']}..{report['head']}").decode().splitlines()
    except (OSError, ValueError, subprocess.SubprocessError):
        return False
    return observed == expected


def _same_execution_budget(actual, expected):
    return actual == expected and all(type(actual[field]) is int for field in (
        "limit", "used", "minimumRemaining", "shortfall",
    ))


def _confirmed_execution_budget(dispatch, report, target):
    execution = dispatch.current.data
    if (dispatch.current.code != 1 or execution is None or report.get("stop") != EXECUTION_BUDGET_REASON
            or report.get("approval") != "delegated" or report.get("pending", True) is not None
            or not all(key in execution and key in report and execution[key] == report[key]
                       for key in EXECUTION_STOP_FIELDS)
            or any(_counter(execution[key]) is None for key in ("generation", "committedSteps", "callCount", "reservedCalls"))):
        return None
    used = _execution_starts(report, dispatch.planning_report)
    if used is None:
        return None
    expected = _execution_shortfall(report, used)
    if (expected is None or not _same_execution_budget(execution["executionBudgetStop"], expected)
            or not _same_execution_budget(report["executionBudgetStop"], expected)
            or not _committed_execution_prefix(report, target)
            or not _execution_journal_matches(report, dispatch.planning_report)):
        return None
    last = report["history"][-1]
    evidence = {**expected, "ref": report["ref"], "head": report["head"]}
    return expected if last.get("event") == "stopped" and _same_execution_budget(last.get("evidence"), evidence) else None


def _classify_execution_stop(dispatch, report, target, gaps):
    if not dispatch.executed or dispatch.current.stop:
        return dispatch
    execution = dispatch.current.data or {}
    cause = _stop(dispatch.current, execution)
    if cause in ("timeout", "no-output"):
        return replace(dispatch, current=replace(dispatch.current, stop=cause))
    if not any(snapshot.get("stop") == EXECUTION_BUDGET_REASON or snapshot.get("executionBudgetStop") is not None
               for snapshot in (execution, report or {})):
        return dispatch
    diagnosis = _confirmed_execution_budget(dispatch, report, target) if target is not None else None
    if diagnosis is None:
        gaps.append("The execution call budget stop could not be verified against the stopped checkpoint and role receipts")
    stop = "budget-exhausted" if diagnosis is not None else "budget-unverified"
    return replace(dispatch, current=replace(dispatch.current, stop=stop), diagnosis=diagnosis)


def _prepare_recipe(path, root, binding, variant):
    recipe = variant["recipe"]
    if (recipe["setup"] != [] or not recipe["checks"] or recipe["models"] != variant["task_settings"]["team"]
            or recipe["parallel"] != variant["parallelism"] or binding.project != root / "project"
            or recipe.get("planningMode", "detailed") != variant.get("planning_mode", "detailed")
            or variant["requested"]["provider"] != "openai" or variant["requested"]["service_tier"] != "default"):
        raise ValueError("Task adapter requires the frozen Wallet recipe and starter")
    if path.exists():
        if json.loads(path.read_text()) != recipe:
            raise ValueError("Task recipe changed after preview")
    else:
        path.write_text(json.dumps(recipe, indent=2) + "\n", encoding="utf-8")
    return recipe


def _dispatch(invoke, store, recipe_path, binding, variant, gaps, deadline, dialogue):
    dispatch = TaskDispatch()
    try:
        _verify_source(binding)
        dispatch = replace(dispatch, stage="plan")
        current = invoke("plan", variant["prompt"], "--config", str(recipe_path), "--live")
        dispatch = replace(dispatch, current=current, task_id=_task_id(store))
        while True:
            plan = dispatch.current.data
            if dispatch.current.code != 0 and not (dispatch.current.code == 1 and plan and plan.get("phase") == "blocked"):
                return dispatch
            if dispatch.task_id is None or not _matches(plan, variant, binding, dispatch):
                gaps.append("Task plan did not match the frozen inputs or the exact expected revision")
                return dispatch
            phase = _planning_phase(plan, binding)
            if phase is None or not all(key in plan for key in (*PLANNING_BINDING, *PLANNING_FIELDS)):
                gaps.append("Task planning did not produce settled questions or an independently reviewed Wallet plan")
                return dispatch
            dispatch = replace(dispatch, pinned_plan={key: plan[key] for key in PLANNING_BINDING})
            label = phase if dispatch.stage == "plan" else f"{phase}-{plan['revision']}"
            receipt = invoke("report", dispatch.task_id, label=label)
            runner_stop = phase == "runner-blocked"
            if (receipt.code != 0 or not _matches(receipt.data, variant, binding, dispatch)
                    or not all(key in receipt.data and receipt.data[key] == plan[key] for key in PLANNING_FIELDS)
                    or not _planning_receipts(receipt.data, dispatch.planning_report, runner_stop=runner_stop)):
                gaps.append("The planning report did not verify the exact checkpoint and cumulative role receipts")
                return dispatch
            diagnosis = None
            if runner_stop:
                diagnosis = _confirmed_stop(receipt.data, dispatch.planning_report, plan.get("generation"))
                if diagnosis is None:
                    gaps.append("The runner stop did not match the settled planning history and call evidence")
                    return dispatch
            dispatch = replace(dispatch, planning_report=receipt.data)
            if phase == "reviewed":
                break
            if phase in ("blocked", "runner-blocked"):
                _verify_source(binding)
                reviewer = {} if runner_stop else {"reviewer": receipt.data["calls"][-1]["sessionId"]}
                if dialogue:
                    dialogue.record("blocked", plan["ref"], starts=plan["callCount"], **reviewer)
                return replace(dispatch, current=replace(dispatch.current, stop="blocked"), diagnosis=diagnosis)

            ref = plan["ref"]
            questions = plan["plan"]["questions"] or plan["review"]["questions"]
            if dialogue and (reason := _revision_budget(receipt.data)):
                dialogue.record("needs_decision", ref, questions=questions, starts=plan["callCount"])
                return replace(dispatch, current=replace(dispatch.current, stop=reason))
            instruction = dialogue.clarify(ref, questions, deadline, starts=plan["callCount"]) if dialogue else None
            if instruction is None:
                return replace(dispatch, current=replace(dispatch.current, stop="needs_decision"))

            dispatch = replace(dispatch, current=Invocation(stop="error"), stage="revise", pinned_plan=None,
                               instructions=(*dispatch.instructions, instruction),
                               prior_refs=(*dispatch.prior_refs, ref))
            _verify_source(binding)
            current = invoke("revise", dispatch.task_id, instruction, "--ref", ref,
                             "--config", str(recipe_path), "--live", label=f"revise-{len(dispatch.instructions) + 1}")
            dispatch = replace(dispatch, current=current)

        _verify_source(binding)
        if dialogue is not None:
            dialogue.record("ready_for_approval", plan["ref"], reviewer=receipt.data["calls"][-1]["sessionId"],
                            starts=plan["callCount"])
        dispatch = replace(dispatch, stage="approve")
        result = invoke("approve", dispatch.task_id, "--ref", plan["ref"], "--delegated")
        dispatch = replace(dispatch, current=result)
        if result.code != 0:
            return dispatch

        approved = result.data
        if (not _matches(approved, variant, binding, dispatch) or approved.get("approval") != "delegated"
                or approved.get("phase") != "approved" or approved.get("pending", True) is not None
                or approved.get("stop", True) is not None or approved.get("head") != binding.base
                or any(approved.get(key) != plan[key] for key in ("callCount", "reservedCalls"))):
            gaps.append("Task approval did not match the reviewed plan and delegated policy")
            return dispatch
        if dialogue is not None:
            dialogue.record("approved", plan["ref"], actor="delegated")

        _verify_source(binding)
        dispatch = replace(dispatch, stage="execute")
        result = invoke("execute", dispatch.task_id, "--live", "--trust-project")
        return replace(dispatch, current=result, executed=result.code is not None or result.uncertain)
    except (OSError, ValueError, subprocess.SubprocessError):
        gaps.append("Could not verify the task store, runtime or frozen starter checkout")
        return dispatch


def _read_report(invoke, dispatch, variant, binding, gaps):
    if dispatch.current.stop in SETTLED_PLANNING_STOPS:
        return dispatch.planning_report, False
    report, conflicting = None, False
    if dispatch.task_id is None:
        gaps.append("No private task identity was available")
    else:
        # Collection is read-only and has its own short bound after execution stops.
        try:
            receipt = invoke("report", dispatch.task_id, until=time.monotonic() + REPORT_SECONDS)
        except (OSError, ValueError, subprocess.SubprocessError):
            receipt = Invocation(stop="error")
        if (receipt.code == 0 and _matches(receipt.data, variant, binding, dispatch)
                and (not dispatch.instructions
                     or ("pending" in receipt.data and _extends_calls(receipt.data, dispatch.planning_report)))):
            report = receipt.data
        elif receipt.data is not None:
            conflicting = True
            gaps.append("The cumulative task report did not match the frozen task")
        else:
            gaps.append("The cumulative task report was unavailable")

    execution = dispatch.current.data
    if dispatch.executed and execution is not None and not _matches(execution, variant, binding, dispatch):
        conflicting = True
        gaps.append("Task execution did not match the reviewed task and guidance")
    return report, conflicting


def _candidate_binding(report, dispatch, binding, store, gaps):
    if report.get("approval") != "delegated":
        gaps.append("The final task checkpoint did not match the delegated approval")
        return None
    if report.get("phase") == "ready" and not _delivery_receipts(report):
        gaps.append("The final task report did not verify runner commits, reviews and both approved check observations")
        return None
    try:
        return _linked_binding(binding, store, dispatch.task_id, report)
    except (OSError, ValueError, subprocess.SubprocessError):
        gaps.append("The designated task worktree, branch or source ancestry could not be verified")
        return None


def _outcome(dispatch, report, checkpoint, target, uncertain, expected_team, gaps):
    handoff = None
    if target is not None:
        handoff = json.dumps({key: report.get(key) for key in (
            "id", "phase", "ref", "head", "plan", "review", "committedSteps", "verification", "codeReviews", "stop",
            "launcher", "guidanceDigest", "project", "approval", "changes",
        )}, indent=2, ensure_ascii=False) + "\n"
    sessions, usage_complete = _sessions(report or {}, expected_team)
    usage_complete = usage_complete and not uncertain
    if not usage_complete:
        gaps.append("Task role usage is incomplete")
    if sessions and any(session["responses"] is None for session in sessions):
        gaps.append("Task report does not include model response counts for all role sessions")
    if sessions and any(any(value is None for value in session["observed"].values()) for session in sessions):
        gaps.append("Task report does not verify all observed model, effort, service tier and provider settings")
    internal_ready = target is not None and report.get("phase") == "ready"
    completed = dispatch.current.code == 0 and internal_ready
    corrections = None
    if report is not None and not uncertain and _counter(report.get("callCount")) == len(sessions):
        corrections = sum(session["role"] == "corrector" for session in sessions)
    phase = checkpoint.get("phase")
    return {
        "workflow": {"stop": "completed" if completed else _stop(dispatch.current, checkpoint),
                     "stage": phase if isinstance(phase, str) else dispatch.stage,
                     "corrections": corrections, "handoff_present": handoff is not None,
                     "internal_ready": internal_ready,
                     **({"diagnosis": dispatch.diagnosis} if dispatch.diagnosis else {})},
        "detail_activity": _detail_activity(report or {}),
        "sessions": sessions, "usage_complete": usage_complete, "approval_seconds": 0.0, "gaps": gaps,
        "binding": target, "handoff": handoff, "uncertain": uncertain,
    }


def run_task(root: Path, binding: Binding, variant: dict, env: dict, deadline: float, *,
             runner: Path, verify_runtime, dialogue=None) -> dict:
    """Run a Wallet task, allowing verified questions to revise it before independent approval."""
    evidence = root / "task"
    evidence.mkdir(mode=0o700, exist_ok=True)
    store = evidence / "store"
    recipe_path = evidence / "recipe.json"
    recipe = _prepare_recipe(recipe_path, root, binding, variant)
    command = [str(runner), "--home", str(store), "--json", "task"]

    def invoke(action, *args, until=deadline, label=None):
        verify_runtime()
        if json.loads(_regular_file(recipe_path)) != recipe:
            raise ValueError("Frozen task recipe changed before invocation")
        return _invoke(command, action, args, evidence, binding.project, env, until, label or action)

    gaps = []
    dispatch = _dispatch(invoke, store, recipe_path, binding, variant, gaps, deadline, dialogue)
    report, conflicting = _read_report(invoke, dispatch, variant, binding, gaps)
    if dispatch.stage == "revise" and dispatch.current.stop not in SETTLED_PLANNING_STOPS:
        dialogue.record("revision_failed", dispatch.planning_report["ref"])
    checkpoint = report or dispatch.current.data or {}
    pending = checkpoint.get("pending", True if dispatch.executed else None) is not None
    missing_report = report is None and (dispatch.executed or (
        dispatch.task_id is not None and dispatch.current.code is not None
        and (not conflicting or dispatch.stage == "revise")
    ))
    uncertain = dispatch.current.uncertain or pending or missing_report
    if uncertain:
        gaps.append("The stopped state of task writers could not be verified")
    target = None
    if dispatch.executed and report is not None and not uncertain and not conflicting:
        target = _candidate_binding(report, dispatch, binding, store, gaps)
    dispatch = _classify_execution_stop(dispatch, report, target, gaps)
    accounting = dispatch.planning_report if report is None and dispatch.instructions else report
    return _outcome(dispatch, accounting, checkpoint, target, uncertain,
                    variant["task_settings"]["team"], gaps)
