"""Assemble the task CLI's fixed private Codex path and isolated check environment."""

import hashlib
from pathlib import Path
import shlex
import sys

from infrastructure.artifacts import RUNNER
from infrastructure.delivery_project import write_json
from infrastructure.experiment_codex import FIXTURES, SERVICES
from infrastructure.experiment_task import run_task
from infrastructure.participant import isolated_home


def launch_task(root, binding, variant, auth, deadline, endpoint, offline, client_sha256, *, runner):
    with isolated_home(auth) as env:
        home = Path(env["HOME"])
        binary = home / ".local/bin/codex"
        binary.parent.mkdir(parents=True)
        client = ([sys.executable, "-I", "-B", str(FIXTURES / "wallet_role_stub.py")] if offline
                  else [str(Path.home() / ".local/bin/codex")])
        requested = variant["requested"]
        policy = {"client": client, "deadline": deadline, "model": requested["model"], "effort": requested["effort"],
                  "client_sha256": None if offline else client_sha256,
                  "service": SERVICES[requested["service_tier"]],
                  "request_sha256": hashlib.sha256(variant["prompt"].encode()).hexdigest()}
        write_json(home / "wallet-role.json", policy)
        (home / "wallet-docker").write_text(endpoint)
        shim = [sys.executable, "-I", "-B", str(RUNNER / "src/infrastructure/experiment_role.py")]
        binary.write_text('#!/bin/sh\nexec ' + shlex.join(shim) + ' "$@"\n')
        binary.chmod(0o700)
        outcome = run_task(root, binding, variant, env, deadline, runner=runner)
        # Dispatch demonstrates delivery to a client. It cannot establish reading or compliance.
        for log in ("dispatch.jsonl", "wallet-roles.jsonl"):
            path = home / log
            if path.exists():
                (root / "task" / log).write_bytes(path.read_bytes())
        return outcome
