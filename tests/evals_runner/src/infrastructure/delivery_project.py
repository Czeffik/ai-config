"""Isolate Git commands and fingerprint experiment inputs."""

import json
import os
import subprocess

from domain.trials import digest
from infrastructure.artifacts import file_digest, fixture_file


def git(project, *args, input=None):
    env = {"PATH": os.environ["PATH"], "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
           "GIT_NO_REPLACE_OBJECTS": "1", "GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C"}
    return subprocess.check_output(
        ["git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false",
         "-c", "user.name=Delivery participant", "-c", "user.email=desk@example.invalid", *args],
        cwd=project, env=env, input=input, stderr=subprocess.PIPE, timeout=30)


def write_json(path, data):
    path.write_text(json.dumps(data, indent=2, allow_nan=False) + "\n")


def tree_hash(base, *, exclude=()):
    entries = {}
    for path in sorted(base.rglob("*")):
        name = path.relative_to(base).as_posix()
        if name in exclude:
            continue
        if path.is_symlink():
            raise ValueError(f"Unexpected link in evidence: {path}")
        if path.is_file():
            entries[name] = file_digest(path)
    return digest(entries)


def fixture_hash(base, names):
    return digest({name: file_digest(fixture_file(base, name)) for name in names})
