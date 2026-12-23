"""Prepare one isolated project and capture a local Codex participant's evidence."""

from contextlib import contextmanager
import json
import os
from pathlib import Path
import sqlite3
import subprocess
from tempfile import TemporaryDirectory
import time

from account_usage import read_team
from artifacts import REPO, file_digest, fixture_sha256
from clients import codex_command
from runtime_inputs import copy_shared_inputs, copy_skill_inputs


SETTINGS = ("agents.enabled=false", "skills.bundled.enabled=false", "features.memories=false",
            'web_search="disabled"', 'approval_policy="never"')
TIMEOUT = 180


def participant_prompt(case, condition):
    """Keep the task identical. Name an explicit-only skill only in its own condition."""
    if condition == "skill":
        policy = REPO / "skills" / case.suite / "agents/openai.yaml"
        if policy.is_file() and "  allow_implicit_invocation: false" in policy.read_text().splitlines():
            return f"${case.suite}\n\n" + case.prompt
    return case.prompt


def prepare(directory, case, condition):
    if condition not in case.conditions:
        raise ValueError(f"Unknown condition {condition}")
    project = directory / "project"
    sources = project / "sources"
    sources.mkdir(parents=True)
    subprocess.run(["git", "init", "--quiet", str(project)], check=True)
    for name, text in case.sources.items():
        (sources / name).write_text(text)
    (directory / "prompt.txt").write_text(participant_prompt(case, condition))
    if condition != "plain":
        copy_shared_inputs(REPO, project)
        (project / "AGENTS.md").symlink_to("rules/collaboration.md")
    if condition == "skill":
        if not copy_skill_inputs(REPO, project, case.suite):
            raise ValueError(f"No runtime skill available for {case.suite}")
        catalog = project / ".agents/skills"
        catalog.mkdir(parents=True)
        (catalog / case.suite).symlink_to(Path("../../skills") / case.suite)
    return fixture_sha256(directory)


@contextmanager
def isolated_home(auth):
    """Expose the CLI login only for the process lifetime, outside the measured workspace."""
    with TemporaryDirectory(prefix="eval-home-") as name:
        base = Path(name).resolve()
        home, tmp = base / "home", base / "tmp"
        codex = home / ".codex"
        codex.mkdir(parents=True)
        tmp.mkdir()
        env = {k: os.environ[k] for k in ("PATH", "LANG", "LC_ALL", "HTTPS_PROXY", "HTTP_PROXY",
                                         "NO_PROXY", "SSL_CERT_FILE") if k in os.environ}
        env.update(HOME=str(home), CODEX_HOME=str(codex), TMPDIR=str(tmp))
        if auth:
            (codex / "auth.json").symlink_to(auth)
        yield env


def login():
    home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
    auth = home.resolve() / "auth.json"
    if not auth.is_file():
        raise ValueError("Isolated Codex runs require a file-backed CLI login in CODEX_HOME")
    return auth


def settings_args():
    return [arg for setting in SETTINGS for arg in ("-c", setting)]


def session_observations(home, skill, trace):
    """Match the isolated session to this CLI invocation before retaining selected evidence."""
    with trace.open() as stream:
        start = json.loads(stream.readline())
    thread_id = start["thread_id"]
    if start["type"] != "thread.started" or not thread_id:
        return {}
    seen = {"thread_id": thread_id}
    home = Path(home)
    if (home / "state_5.sqlite").is_file():
        threads = read_team(home / "state_5.sqlite", thread_id)
        if len(threads) != 1:
            return {}
        root = threads[0]
        seen.update(model=root.model, effort=root.effort)
    sessions = [path for path in (home / "sessions").rglob("rollout-*.jsonl")
                if path.stem.endswith(thread_id)]
    if len(sessions) != 1:
        return seen
    body = skill.read_text().split("---\n", 2)[-1].strip() if skill.is_file() else ""
    with sessions[0].open() as stream:
        for line in stream:
            record = json.loads(line)
            data = record.get("payload", {})
            if record.get("type") == "turn_context":
                for key in ("model", "effort"):
                    if data.get(key):
                        if seen.get(key) and seen[key] != data[key]:
                            return {}
                        seen[key] = data[key]
            if not body or record.get("type") != "response_item":
                continue
            if data.get("type") == "message" and data.get("role") == "user":
                content = data.get("content", [])
                if isinstance(content, list) and any(isinstance(c, dict) and body in (c.get("text") or "")
                                                     for c in content):
                    seen["loaded"] = True
            if data.get("type") in ("custom_tool_call_output", "function_call_output"):
                output = data.get("output")
                if isinstance(output, str) and body in output:
                    seen["loaded"] = True
    return seen


def invoke(directory, case, condition, model, effort, auth):
    fingerprint = prepare(directory, case, condition)
    command = codex_command(directory, "openai", model, effort)
    command[2:2] = ["--ignore-user-config", *settings_args()]
    trace = directory / "trace.jsonl"
    log = directory / "stderr.log"
    answer = directory / "answer.txt"
    observed = {}
    with isolated_home(auth) as env, trace.open("w") as out, log.open("w") as err:
        started = time.monotonic()
        try:
            result = subprocess.run(command, cwd=directory / "project", env=env, input=(directory / "prompt.txt").read_text(),
                                    text=True, stdout=out, stderr=err, timeout=TIMEOUT)
            exit_code = result.returncode
        except subprocess.TimeoutExpired:
            print(f"Participant exceeded {TIMEOUT} seconds", file=err)
            exit_code = 124
        seconds = round(time.monotonic() - started, 2)
        skill = directory / "project/skills" / case.suite / "SKILL.md"
        if not exit_code:
            try:
                observed = session_observations(env["CODEX_HOME"], skill, trace)
            except (OSError, sqlite3.Error, ValueError, KeyError, TypeError) as error:
                print(f"Session evidence unavailable: {error}", file=err)
    return {"suite": case.suite, "case": case.name, "condition": condition,
            "input_sha256": fingerprint, "exit_code": exit_code, "seconds": seconds,
            "observed": observed, "trace_sha256": file_digest(trace),
            "answer_sha256": file_digest(answer) if answer.is_file() else None}


def submission(directory, record, case, model, effort):
    """Verify saved artifacts on both the live and offline grading paths."""
    trace = directory / "trace.jsonl"
    answer = directory / "answer.txt"
    if (fixture_sha256(directory) != record["input_sha256"]
            or (directory / "prompt.txt").read_text() != participant_prompt(case, record["condition"])
            or file_digest(trace) != record["trace_sha256"]
            or (file_digest(answer) if answer.is_file() else None) != record["answer_sha256"]):
        raise ValueError(f"Inputs, trace or answer changed in {directory}")
    if record["exit_code"]:
        return "error", None, None, None
    try:
        events = [json.loads(line) for line in trace.read_text().splitlines()]
    except ValueError:
        events = []
    observed = record["observed"]
    if (not events or not all(isinstance(e, dict) for e in events)
            or events[0].get("type") != "thread.started" or events[-1].get("type") != "turn.completed"
            or not answer.is_file() or observed.get("model") != model or not observed.get("effort")
            or (effort is not None and observed["effort"] != effort)
            or not observed.get("thread_id") or observed["thread_id"] != events[0].get("thread_id")):
        return "unverified", None, None, None
    usage = events[-1].get("usage") or {}
    counts = [usage.get(key) for key in ("input_tokens", "output_tokens")]
    tokens = sum(counts) if all(type(n) is int and n >= 0 for n in counts) else None
    loaded = observed.get("loaded")
    if record["condition"] == "skill" and not loaded:
        path = directory / "project/skills" / case.suite / "SKILL.md"
        body = path.read_text().split("---\n", 2)[-1].strip()
        outputs = [e.get("item", {}).get("aggregated_output", "") for e in events if e.get("type") == "item.completed"]
        if any(body in (text or "") for text in outputs):
            loaded = True
    return "completed", answer.read_text(), tokens, loaded
