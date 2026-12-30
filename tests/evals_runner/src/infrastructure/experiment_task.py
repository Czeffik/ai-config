"""Run a frozen Wallet experiment variant through the ai-runner task CLI."""

from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import time

from infrastructure.artifacts import REPO
from infrastructure.comparison_project import (
    Binding, SCOPE, _directory_identity, _editable, _location, _regular_file, _safe_path, _verify_binding,
)
from infrastructure.delivery_project import git


ROLES = ("planner", "planReviewer", "implementer", "corrector", "codeReviewer")
TASK_ID = re.compile(r"[0-9a-f]{12}")
PLAN_REF = re.compile(r"[0-9a-f]{64}")
GUIDANCE_DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
REVISION = re.compile(r"[0-9a-f]{40}")
REPORT_SECONDS = 10


@dataclass(frozen=True)
class Invocation:
    code: int | None = None
    data: dict | None = None
    stop: str | None = None
    uncertain: bool = False


def _invoke(command, action, args, evidence, project, env, deadline):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        return Invocation(stop="timeout")
    stdout = evidence / f"{action}.stdout.json"
    stderr = evidence / f"{action}.stderr.log"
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
            return Invocation(stop=stop, uncertain=action in {"plan", "execute"})
    try:
        data = json.loads(stdout.read_text(encoding="utf-8"))
    except (UnicodeError, ValueError):
        data = None
    if code < 0:
        return Invocation(code, stop="interrupted", uncertain=action in {"plan", "execute"})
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


def _matches(data, variant, binding, task_id, expected_team):
    return (
        data is not None
        and data.get("id") == task_id
        and data.get("repo") == str(binding.project)
        and data.get("base") == binding.base
        and data.get("launcher") == variant["launcher"]
        and data.get("request") == variant["prompt"]
        and data.get("instructions") == []
        and _counter(data.get("revision")) == 1
        and data.get("project") == variant["recipe"]
        and data.get("team") == expected_team
        and isinstance(data.get("ref"), str)
        and PLAN_REF.fullmatch(data["ref"]) is not None
    )


def _reviewed(data, binding):
    guidance = data.get("guidanceDigest")
    if not isinstance(guidance, str) or not GUIDANCE_DIGEST.fullmatch(guidance):
        return False
    if (data.get("phase") != "reviewed" or "pending" not in data or data["pending"] is not None
            or "approval" not in data or data["approval"] is not None or data.get("head") != binding.base):
        return False
    plan, review = data.get("plan"), data.get("review")
    if (not isinstance(plan, dict) or not isinstance(review, dict)
            or plan.get("questions") != [] or review.get("blocking") != []
            or not isinstance(plan.get("criteria"), list) or not plan["criteria"]):
        return False
    steps = plan.get("steps")
    if not isinstance(steps, list) or not steps:
        return False
    protected = {name.lower() for name in SCOPE["immutable"]}
    for step in steps:
        if not isinstance(step, dict) or not isinstance(step.get("files"), list) or not step["files"]:
            return False
        for name in step["files"]:
            if (not isinstance(name, str) or not _safe_path(name) or not _editable(name)
                    or name.lower() in protected):
                return False
    return True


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
    complete = report.get("pending", True) is None and _counter(report.get("callCount")) == len(calls)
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
        phase = {"planner": "plan-detail" if call.get("step") else "plan", "planReviewer": "plan-review",
                 "implementer": "implementation", "corrector": "correction", "codeReviewer": "code-review"}
        observed = {key: _observed_text(call.get(field)) for key, field in (
            ("model", "actualModel"), ("effort", "actualEffort"), ("service_tier", "actualServiceTier"),
            ("provider", "actualProvider"),
        )}
        sessions.append({
            "phase": phase.get(role, "unknown"), "role": role or "unknown", "session": session, "observed": observed,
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


def run_task(root: Path, binding: Binding, variant: dict, env: dict, deadline: float, *,
             runner: Path = REPO / "bin/ai-runner") -> dict:
    """Approve one reviewed scope under the delegated policy and execute its frozen recipe."""
    evidence = root / "task"
    evidence.mkdir(mode=0o700)
    store = evidence / "store"
    recipe_path = evidence / "recipe.json"
    choice = {key: variant["requested"][key] for key in ("model", "effort")}
    expected_team = dict.fromkeys(ROLES, choice)
    recipe = variant["recipe"]
    if (recipe["setup"] != [] or not recipe["checks"] or recipe["models"] != expected_team
            or recipe["parallel"] != variant["parallelism"] or binding.project != root / "project"
            or variant["requested"]["provider"] != "openai"):
        raise ValueError("Task adapter requires the frozen Wallet recipe and starter")
    recipe_path.write_text(json.dumps(recipe, indent=2) + "\n", encoding="utf-8")
    command = [str(runner), "--home", str(store), "--json", "task"]

    def invoke(action, *args, until=deadline):
        return _invoke(command, action, args, evidence, binding.project, env, until)

    gaps = []
    stage, task_id, approved, executed = "preflight", None, None, False
    current = Invocation(stop="error")
    reviewed = None

    def matches(data):
        return (_matches(data, variant, binding, task_id, expected_team)
                and (reviewed is None or (data["ref"], data.get("guidanceDigest")) == reviewed))

    try:
        _verify_source(binding)
        stage = "plan"
        current = invoke(stage, variant["prompt"], "--config", str(recipe_path), "--live")
        task_id = _task_id(store)
        plan = current.data
        if current.code == 0:
            if task_id is None or not matches(plan):
                gaps.append("Task plan did not match the frozen launcher, source, request, recipe and team")
            elif not _reviewed(plan, binding):
                gaps.append("Task plan needs a passing review, pinned guidance and Wallet-scoped editable files")
            else:
                reviewed = (plan["ref"], plan["guidanceDigest"])
                _verify_source(binding)
                stage = "approve"
                current = invoke(stage, task_id, "--ref", plan["ref"], "--delegated")
                approved = current.data
                if current.code == 0:
                    if (not matches(approved) or approved.get("approval") != "delegated"
                            or approved.get("phase") != "approved" or approved.get("pending", True) is not None
                            or approved.get("plan") != plan["plan"] or approved.get("review") != plan["review"]):
                        gaps.append("Task approval did not match the reviewed plan and delegated policy")
                    else:
                        _verify_source(binding)
                        stage = "execute"
                        current = invoke(stage, task_id, "--live", "--trust-project")
                        executed = current.code is not None or current.uncertain
    except (OSError, ValueError, subprocess.SubprocessError):
        gaps.append("Could not verify the task store or frozen starter checkout")

    report, conflicting_report = None, False
    if task_id is not None:
        # Collection is read-only and has its own short bound after execution stops.
        receipt = invoke("report", task_id, until=time.monotonic() + REPORT_SECONDS)
        if receipt.code == 0 and matches(receipt.data):
            report = receipt.data
        elif receipt.data is not None:
            conflicting_report = True
            gaps.append("The cumulative task report did not match the frozen task")
        else:
            gaps.append("The cumulative task report was unavailable")
    else:
        gaps.append("No private task identity was available")

    if executed and current.data is not None and not matches(current.data):
        conflicting_report = True
        gaps.append("Task execution did not match the reviewed task and guidance")
    checkpoint = report or current.data or {}
    pending = checkpoint.get("pending", True if executed else None) is not None
    uncertain = current.uncertain or pending
    if uncertain:
        gaps.append("The stopped state of task writers could not be verified")
    if isinstance(checkpoint.get("phase"), str):
        stage = checkpoint["phase"]

    target, handoff = None, None
    if executed and not uncertain and not conflicting_report:
        if (matches(checkpoint) and checkpoint.get("approval") == "delegated"
                and checkpoint.get("plan") == approved["plan"] and checkpoint.get("review") == approved["review"]):
            try:
                target = _linked_binding(binding, store, task_id, checkpoint)
            except (OSError, ValueError, subprocess.SubprocessError):
                gaps.append("The designated task worktree, branch or source ancestry could not be verified")
        else:
            gaps.append("The final task checkpoint did not match the delegated approval")
        if target is not None and report is not None:
            handoff = json.dumps({key: report.get(key) for key in (
                "id", "phase", "ref", "head", "plan", "review", "committedSteps", "verification", "codeReviews", "stop",
                "launcher", "guidanceDigest",
            )}, indent=2, ensure_ascii=False) + "\n"

    sessions, usage_complete = _sessions(report or {}, expected_team)
    usage_complete = usage_complete and not uncertain
    if not usage_complete:
        gaps.append("Task role usage is incomplete")
    if sessions and any(session["responses"] is None for session in sessions):
        gaps.append("Task report does not include model response counts for all role sessions")
    if sessions and any(any(value is None for value in session["observed"].values()) for session in sessions):
        gaps.append("Task report does not verify all observed model, effort, service tier and provider settings")
    internal_ready = (executed and not uncertain and not conflicting_report
                      and checkpoint.get("phase") == "ready")
    completed = current.code == 0 and internal_ready
    corrections = None
    if report is not None and not uncertain and _counter(report.get("callCount")) == len(sessions):
        corrections = sum(session["role"] == "corrector" for session in sessions)
    return {
        "workflow": {"stop": "completed" if completed else _stop(current, checkpoint), "stage": stage,
                     "corrections": corrections, "handoff_present": handoff is not None,
                     "internal_ready": internal_ready},
        "sessions": sessions, "usage_complete": usage_complete, "approval_seconds": 0.0, "gaps": gaps,
        "binding": target, "handoff": handoff, "uncertain": uncertain,
    }
