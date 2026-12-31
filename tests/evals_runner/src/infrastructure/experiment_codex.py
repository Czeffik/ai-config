"""Run standalone Wallet sessions in fresh homes and retain scoped usage evidence."""

from contextlib import ExitStack
import json
from pathlib import Path
import re
import shlex
import sqlite3
import subprocess
import sys
import time

from domain.experiment import ACCESS_BLOCKED
from domain.parsing import parse_answer
from domain.trials import digest
from infrastructure.account_usage import completed_trace_usage, count_responses, read_team
from infrastructure.artifacts import RUNNER, file_digest
from infrastructure.clients import codex_command
from infrastructure.delivery import run_client
from infrastructure.delivery_project import git, tree_hash, write_json
from infrastructure.experiment_checks import participant_checks
from infrastructure.java_delivery import STARTER_FILES
from infrastructure.participant import isolated_home


SERVICES = {"standard": "default", "priority": "fast"}
FIXTURES = RUNNER / "tests/fixtures"
UNREADABLE = (OSError, sqlite3.Error, TypeError, KeyError, ValueError, IndexError, AttributeError)
APPLE_GIT = "/Library/Developer/CommandLineTools/usr/bin/git"


def phases(adapter):
    return ("planning", "implementation") if adapter == "skills" else ("implementation",)


def check_client(expected):
    if file_digest(Path.home() / ".local/bin/codex") != expected:
        raise ValueError("Codex executable changed since preview")


def wallet_shell(project, guidance, scratch, planning):
    """Grant local Git operations only in the standalone, disposable main checkout."""
    # TMPDIR is the private scratch path. A second :tmpdir deny would block the check helper.
    filesystem = {":root": "deny", ":minimal": "read", ":slash_tmp": "deny",
                  str(project): "read" if planning else "write", str(guidance): "read", str(scratch): "write"}
    path = "/usr/bin:/bin"
    if sys.platform == "darwin":
        # /usr/bin/git uses developer tool discovery, which the restricted shell cannot perform.
        filesystem[APPLE_GIT] = "read"
        path = str(Path(APPLE_GIT).parent) + ":" + path
    metadata = project / ".git"
    filesystem[str(metadata)] = "read"
    if not planning:
        for name in ("index", "index.lock", "COMMIT_EDITMSG", "HEAD.lock", "AUTO_MERGE.lock", "packed-refs.lock",
                     "refs/heads/main", "refs/heads/main.lock", "objects", "logs/HEAD", "logs/refs/heads/main"):
            filesystem[str(metadata / name)] = "write"
        for name in ("objects/info", "objects/pack"):
            filesystem[str(metadata / name)] = "read"
    env = {"PATH": path, "TMPDIR": str(scratch), "GIT_AUTHOR_NAME": "Wallet", "GIT_COMMITTER_NAME": "Wallet",
           "GIT_AUTHOR_EMAIL": "wallet@example.invalid", "GIT_COMMITTER_EMAIL": "wallet@example.invalid",
           "GIT_CONFIG_NOSYSTEM": "1", "GIT_ATTR_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
           "GIT_TERMINAL_PROMPT": "0", "GIT_CONFIG_COUNT": "1",
           "GIT_CONFIG_KEY_0": "core.hooksPath", "GIT_CONFIG_VALUE_0": "/dev/null"}
    settings = ["permissions.wallet.filesystem=" + inline_table(filesystem), "permissions.wallet.network.enabled=false",
                'shell_environment_policy.inherit="none"', "shell_environment_policy.set=" + inline_table(env)]
    return settings, env


def inline_table(values):
    return "{" + ", ".join(f"{json.dumps(k)}={json.dumps(v)}" for k, v in values.items()) + "}"


def sandbox(project, guidance, env, planning, script, *paths, timeout=30):
    """Run a local control with the same permissions and shell environment as Codex exec."""
    settings, shell = wallet_shell(project, guidance, env["TMPDIR"], planning)
    (Path(env["CODEX_HOME"]) / "config.toml").write_text("\n".join(settings))
    return subprocess.run(
        [Path.home() / ".local/bin/codex", "sandbox", "-P", "wallet", "--",
         "/usr/bin/env", "-i", *(f"{k}={v}" for k, v in shell.items()), "/bin/sh", "-ec", script, "wallet", *paths],
        cwd=project, env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=timeout,
    )


def supplied_inputs(project, guidance):
    paths = [project / name for name in STARTER_FILES]
    paths.extend(path for path in sorted(guidance.rglob("*")) if path.is_file())
    return paths


def check_reads(binding, guidance, adapter, phase):
    """Check the starter and supplied guidance without a login or a participant session."""
    paths = supplied_inputs(binding.project, guidance)
    script = """git rev-parse --verify HEAD
for file do
    /bin/cat "$file" >/dev/null || { echo "$file"; exit 1; }
done"""
    label = f"Wallet {adapter} {phase} sandbox preflight"
    with isolated_home(None) as env:
        try:
            result = sandbox(binding.project, guidance, env, phase == "planning", script, *paths)
        except (OSError, subprocess.SubprocessError) as exc:
            raise ValueError(f"{label} could not complete the read probe") from exc
    if result.returncode or result.stdout.strip() != binding.base:
        for path in paths:
            if result.stdout == f"{binding.base}\n{path}\n":
                raise ValueError(f"{label} failed to read {path.relative_to(binding.project.parent)}")
        raise ValueError(f"{label} failed to verify the starter or run the read probe (exit {result.returncode})")


def command(directory, project, guidance, requested, skills, scratch, planning):
    base = codex_command(directory, "openai", requested["model"], requested["effort"])
    base[0] = str(Path.home() / ".local/bin/codex")
    base[base.index("--cd") + 1] = str(project)
    # A legacy --sandbox flag would override the named filesystem permissions.
    base[2:4] = ["--ignore-user-config"]
    profile, _ = wallet_shell(project, guidance, scratch, planning)
    settings = ['default_permissions="wallet"', 'approval_policy="never"', 'forced_login_method="chatgpt"',
                *([f'service_tier="{SERVICES[requested["service_tier"]]}"']
                  if requested["service_tier"] != "default" else []),
                *profile,
                "agents.enabled=" + str(skills).lower(), "skills.bundled.enabled=false", "allow_login_shell=false",
                'web_search="disabled"', "project_doc_max_bytes=0", "mcp_servers={}"]
    disabled = ("apps", "hooks", "plugins", "memories", "request_permissions_tool", "system_proxy_fallback")
    return [*base[:-1], *(arg for item in settings for arg in ("-c", item)),
            *(arg for flag in disabled for arg in ("--disable", flag)), "-"]


def observed(thread):
    result = {"provider": thread.provider, "model": thread.model, "effort": thread.effort, "service_tier": None}
    with Path(thread.rollout).open() as rollout:
        for line in rollout:
            event = parse_answer(line)
            if event["type"] != "turn_context":
                continue
            for key in ("model", "effort", "service_tier"):
                value = event["payload"].get(key)
                if value:
                    if key == "service_tier":
                        value = {"default": "standard", "fast": "priority"}.get(value, value)
                    if result[key] and result[key] != value:
                        return {**result, key: "inconsistent"}
                    result[key] = value
    return result


def root_trace(directory):
    return [parse_answer(line) for line in (directory / "trace.jsonl").read_text().splitlines()]


def denied_read(item, inputs):
    """Require a failed read and an OS diagnostic naming the same supplied input."""
    code = item.get("exit_code")
    if item.get("status") != "failed" or type(code) is not int or code <= 0:
        return False
    command, output = item.get("command"), item.get("aggregated_output")
    if not isinstance(command, str) or not isinstance(output, str):
        return False
    try:
        args = shlex.split(command)
        if len(args) == 3 and Path(args[0]).name in ("sh", "bash", "zsh") and args[1] in ("-c", "-lc"):
            args = shlex.split(args[2])
    except ValueError:
        return False
    for line in output.splitlines():
        match = re.fullmatch(r"(cat|head|tail|sed|grep|rg): (.+): "
                             r"(?:Permission denied|Operation not permitted)(?: \(os error \d+\))?", line)
        # A relative operand can refer to an unrelated working directory.
        if match and args and Path(args[0]).name == match[1] and match[2] in args[1:] and Path(match[2]) in inputs:
            return True
    return False


def access_stop(directory, project, guidance):
    try:
        events = root_trace(directory)
        if (events[0]["type"] != "thread.started" or not events[0]["thread_id"]
                or events[-1]["type"] != "turn.completed"):
            raise ValueError("Incomplete root trace")
        commands = [event for event in events if event["type"] in ("item.started", "item.completed")
                    and event["item"]["type"] == "command_execution"]
    except UNREADABLE:
        return "reported-access-concern", "The root trace is incomplete. The reported restriction is unverified."
    if not commands:
        return "reported-access-concern", "The participant reported a restriction without a recorded root shell command."
    inputs = supplied_inputs(project, guidance)
    if any(denied_read(event["item"], inputs) for event in commands if event["type"] == "item.completed"):
        return "environment-error", "The root shell recorded a denied read of a supplied input."
    return "reported-access-concern", "The root trace does not confirm a denied read of a supplied input."


def sessions(directory, home, phase, seconds):
    """Reconcile the CLI root with per-response counts and linked children before home cleanup."""
    rows, seen = [], set()
    try:
        events = root_trace(directory)
        root = events[0]["thread_id"]
        database = home / "state_5.sqlite"
        if events[0]["type"] != "thread.started" or not root or database.is_symlink():
            raise ValueError("Missing isolated root")
        threads = read_team(database, root)
        roles = {thread.role for thread in threads}
        for thread in threads:
            is_root = thread.thread_id == root
            row = {"phase": phase, "role": thread.role or "root", "session": thread.thread_id, "observed": {},
                   "seconds": seconds if is_root else None, "responses": None, "error": None,
                   "input": None, "cached_input": None, "output": None, "reasoning": None}
            rows.append(row)
            path = Path(thread.rollout).resolve()
            if not path.is_relative_to(home) or path.suffix != ".jsonl":
                raise ValueError("Unexpected rollout")
            row["observed"] = observed(thread)
            responses, usage = count_responses(path, thread.thread_id, root, thread.model, seen, roles)
            if is_root and any(usage[k] != v for k, v in completed_trace_usage(events, threads).items()):
                raise ValueError("Unreconciled root")
            row.update(responses=responses, input=usage["input_tokens"], cached_input=usage["cached_input_tokens"],
                       output=usage["output_tokens"], reasoning=usage.get("reasoning_output_tokens"))
        return rows, bool(rows)
    except UNREADABLE:
        if rows:
            rows[-1]["error"] = "Incomplete session accounting"
        return rows, False


def session(root, binding, variant, auth, deadline, phase, prompt, fixture, checks, client_sha256):
    directory = root / phase
    directory.mkdir()
    skills = variant["adapter"] == "skills"
    with isolated_home(auth) as env, ExitStack() as stack:
        home = Path(env["CODEX_HOME"])
        if checks and phase == "implementation":
            instruction = stack.enter_context(participant_checks(
                binding.project, Path(env["TMPDIR"]), *checks, deadline))
            prompt += "\n" + instruction
        (directory / "prompt.txt").write_text(prompt)
        if skills:
            (home / "skills").symlink_to(root / "guidance/skills", target_is_directory=True)
        args = command(directory, binding.project, root / "guidance", variant["requested"], skills,
                       env["TMPDIR"], phase == "planning")
        if fixture is not None:
            args[:1] = [sys.executable, "-I", "-B", str(FIXTURES / "wallet_codex_stub.py"), fixture, phase]
        else:
            check_client(client_sha256)
        started = time.monotonic()
        if started >= deadline:
            return "timeout", [], False, None, False
        uncertain = False
        with (directory / "trace.jsonl").open("x") as out, (directory / "stderr.log").open("x") as err:
            try:
                code = run_client(args, binding.project, env, prompt, out, err,
                                  timeout=deadline - started, verify_stop=True)
                stop = "error" if code else "completed"
            except subprocess.TimeoutExpired:
                stop = "timeout"
            except subprocess.SubprocessError:
                stop, uncertain = "error", True
        rows, complete = sessions(directory, home, phase, time.monotonic() - started)
    path = directory / "answer.txt"
    answer = path.read_text().strip() if path.is_file() and not path.is_symlink() else None
    if stop == "completed" and not answer:
        stop = "no-output"
    return stop, rows, complete, answer, uncertain


def run_codex(root, binding, variant, auth, deadline, call_seconds, approve, fixture=None, checks=None, client_sha256=None):
    guidance = root / "guidance"
    request = variant["prompt"]
    skills = variant["adapter"] == "skills"
    if variant["rules"]:
        request += f"\nFollow {guidance}/rules/collaboration.md and its reading map."
    rows, gaps, handoff, plan = [], [], None, None
    wait, complete = 0.0, True
    for phase in phases(variant["adapter"]):
        planning = phase == "planning"
        prompt = request
        if skills:
            setting = variant["requested"]
            prompt = ("$deliver-task" if planning else "$implement-change") + "\n" + request
            prompt += (f"\nUse standalone skills under {guidance}/skills. All roles must use "
                       f"{setting['model']} at {setting['effort']} effort and {setting['service_tier']} service.")
            if planning:
                prompt += ("\nPlan only. Include the exact plan, independent review and any blockers in the final answer. "
                           "The operator will decide on this exact handoff before implementation.")
            else:
                prompt += "\nApproved planning handoff\n" + plan
        until = min(deadline, time.monotonic() + call_seconds)
        client_stop, records, reliable, answer, uncertain = session(
            root, binding, variant, auth, until, phase, prompt, fixture, checks, client_sha256)
        stop = client_stop
        rows.extend(records)
        complete &= reliable
        if tree_hash(guidance) != variant["guidance_sha256"]:
            raise ValueError("Experiment guidance changed")
        if stop != "completed":
            break
        if planning and (git(binding.project, "rev-parse", "HEAD").decode().strip() != binding.base
                         or git(binding.project, "status", "--porcelain", "--untracked-files=all")):
            raise ValueError("Planning changed the clean starter")
        if answer.splitlines()[0].strip() == ACCESS_BLOCKED:
            stop, reason = access_stop(root / phase, binding.project, guidance)
            gaps.append(reason)
            break
        if not planning:
            handoff = answer
            break
        phase, plan = "approval", answer
        before = time.monotonic()
        review = approve(plan, deadline)
        approved = (review.get("independent_review") == "pass" and review.get("approved") is True
                    and review.get("handoff_sha256") == digest(plan))
        wait += time.monotonic() - before
        write_json(root / "approval.json", {**review, "approved": approved, "synthetic": fixture is not None})
        if not approved or time.monotonic() >= deadline:
            stop = "timeout" if time.monotonic() >= deadline else "approval-withheld"
            gaps.append("No timely approval of the reviewed planning handoff")
            break
    return {"workflow": {"stop": stop, "client_stop": client_stop, "stage": phase, "handoff_present": bool(handoff),
                         "corrections": None, "internal_ready": False},
            "handoff": handoff, "sessions": rows, "usage_complete": complete and not uncertain,
            "approval_seconds": wait, "binding": binding, "gaps": gaps, "uncertain": uncertain}
