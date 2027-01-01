"""Use the native task client for live dispatch and the runner fixture offline."""

from pathlib import Path
import shlex
import sys

from infrastructure.artifacts import REPO
from infrastructure.codex_client import isolated_home
from infrastructure.experiment_codex import FIXTURES
from infrastructure.experiment_task import run_task
from infrastructure.experiment_task_runtime import task_env


def launch_task(root, binding, variant, deadline, fixture, *, runtime, verify_runtime, dialogue=None):
    env = task_env(runtime["node"])
    if fixture is None:
        return run_task(root, binding, variant, env, deadline, runner=runtime["launcher"],
                        verify_runtime=verify_runtime, dialogue=dialogue)
    with isolated_home(None) as isolated:
        home = Path(isolated["HOME"])
        (home / "tmp").mkdir()
        binary = home / ".local/bin/codex"
        binary.parent.mkdir(parents=True)
        client = [sys.executable, "-I", "-B", str(FIXTURES / "wallet_role_stub.py"), fixture]
        binary.write_text('#!/bin/sh\nexec ' + shlex.join(client) + ' "$@"\n')
        binary.chmod(0o700)
        hook = REPO / "ai-runner/tests/fixtures/project-offline.mjs"
        env.update(task_env(runtime["node"], home=home), TMPDIR=isolated["TMPDIR"],
                   NODE_OPTIONS="--import=" + hook.as_uri(), AI_RUNNER_CHECKS_DOCKER="1")
        outcome = run_task(root, binding, variant, env, deadline, runner=runtime["launcher"],
                           verify_runtime=verify_runtime, dialogue=dialogue)
        marker = home / "wallet-roles.jsonl"
        if marker.is_file():
            (root / "task" / marker.name).write_bytes(marker.read_bytes())
        return outcome
