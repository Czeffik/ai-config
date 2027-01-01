"""Run participant checks through their shell entry point and a local Docker CLI stub."""

import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

from infrastructure.experiment_checks import participant_checks


IMAGE = "sha256:" + "1" * 64
ENDPOINT = "unix:///offline-wallet-test.sock"
DOCKER = r'''
import json
import os
from pathlib import Path
import signal
import sys

config, directory, host, endpoint, operation, *args = sys.argv[1:]
assert (config, host, endpoint) == ("--config", "--host", "unix:///offline-wallet-test.sock")
assert os.environ.get("DOCKER_AUTH_CONFIG") is None
tool = Path(__file__).parent
with (tool / "docker.jsonl").open("a") as log:
    log.write(json.dumps([operation, *args]) + "\n")
if operation == "rm":
    sys.exit(0)
assert operation == "run"
assert "--network=none" in args and "--read-only" in args and "--pull=never" in args
assert args[-3].startswith("sha256:") or args[-2] == "/checks/grade.sh"
suite = args[-1]
mounts = [args[i + 1] for i, arg in enumerate(args) if arg == "--mount"]
paths = {opts["target"]: Path(opts["source"]) for mount in mounts
         for opts in [dict(item.split("=") for item in mount.split(",") if "=" in item)]}
assert set(paths) == {"/desk", "/checks"}
assert not (paths["/desk"] / "secret.txt").exists()
assert (paths["/desk"] / "src/main/java/desk/Main.java").read_text() == "opaque Java source\n"
tools = paths["/checks"]
if suite == "public":
    assert args[-2:] == ["/checks/grade.sh", "public"]
    assert {path.name for path in tools.iterdir()} == {"grade.sh", "PublicChecks.java"}
else:
    assert args[-6:] == ["/checks/replay-observer/observe.sh", "/tmp/product", "javac",
                        "/bin/sh", "/checks/grade.sh", "submitted"]
    assert {str(path.relative_to(tools)) for path in tools.rglob("*") if path.is_file()} == {
        "grade.sh", "replay-observer/WalletReplay.java", "replay-observer/ObserveReplay.java",
        "replay-observer/observe.sh", "replay-observer/bin/java",
    }
    assert os.access(tools / "replay-observer/bin/java", os.X_OK)
if (tool / "pause").exists():
    signal.pause()
print("ran " + suite)
'''


class ExperimentChecks(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.scratch = self.root / "role's scratch"
        self.scratch.mkdir()
        self.project = self.root / "project"
        java = self.project / "src/main/java/desk/Main.java"
        java.parent.mkdir(parents=True)
        java.write_text("opaque Java source\n")
        (self.project / "secret.txt").write_text("outside checker scope\n")
        docker = self.root / "docker"
        docker.write_text(f"#!{sys.executable}\n" + DOCKER)
        docker.chmod(0o700)
        self.log = self.root / "docker.jsonl"
        parent_env = patch.dict(os.environ, {"PATH": f"{self.root}:/usr/bin:/bin", "DOCKER_AUTH_CONFIG": "private"})
        parent_env.start()
        self.addCleanup(parent_env.stop)

    def start(self, seconds=10):
        return participant_checks(self.project, self.scratch, IMAGE, ENDPOINT, time.monotonic() + seconds)

    def shell(self, instruction, suite):
        for command in re.findall(r"`([^`]+)`", instruction):
            if command.endswith(" " + suite):
                return ["/bin/sh", "-c", command]
        self.fail(f"No command for {suite}")

    def requests(self):
        return [json.loads(line) for line in self.log.read_text().splitlines()] if self.log.exists() else []

    def test_role_reuses_the_fixed_isolated_public_and_submitted_commands(self):
        # Given only a role-readable helper and project, and a Docker binary on the parent PATH.
        with self.start() as instruction:
            # When the role runs each public command with a minimal environment.
            for suite in ("public", "submitted", "public"):
                result = subprocess.run(self.shell(instruction, suite), env={"PATH": "/usr/bin:/bin"},
                                        capture_output=True, text=True, timeout=10)
                # Then Docker gets the fixed image, only Java source, and only the selected trusted tools.
                self.assertEqual(0, result.returncode, result)
                self.assertIn(f"ran {suite}", result.stdout)
            self.assertNotIn(ENDPOINT, instruction)
        self.assertEqual(["public", "submitted", "public"], [command[-1] for command in self.requests()])

    def test_java_and_request_symlinks_are_never_followed_by_the_parent(self):
        # Given a participant source shortcut and a fabricated request shortcut.
        secret = self.root / "outside-private"
        secret.write_text("private sentinel\n")
        linked = self.project / "src/main/java/desk/Shortcut.java"
        linked.symlink_to(secret)
        with self.start() as instruction:
            marker = self.scratch / "wallet-checks/public.111.request"
            marker.symlink_to(secret)

            # When requesting a check against the unsafe Java tree.
            result = subprocess.run(self.shell(instruction, "public"), capture_output=True, text=True, timeout=10)

            # Then the checker withholds Docker access for that source, and the sentinel remains private.
            self.assertNotEqual(0, result.returncode)
            self.assertNotIn("private sentinel", result.stdout)
            self.assertEqual([], self.requests())
            self.assertEqual("private sentinel\n", secret.read_text())
            self.assertFalse(marker.is_symlink())

    def test_context_joins_deadline_cleanup_before_returning(self):
        # Given a Docker CLI that stays active after a check begins.
        (self.root / "pause").touch()
        with self.start(seconds=3) as instruction:
            process = subprocess.Popen(self.shell(instruction, "public"), stdout=subprocess.PIPE,
                                       stderr=subprocess.PIPE, text=True)
            self.addCleanup(process.kill)
            until = time.monotonic() + 2.5
            while not self.requests() and time.monotonic() < until:
                time.sleep(0.02)
            self.assertEqual(["run"], [row[0] for row in self.requests()])

        # When leaving the bridge, then its bounded Docker cleanup finished before returning.
        process.communicate(timeout=3)
        self.assertNotEqual(0, process.returncode)
        self.assertEqual(["run", "rm"], [row[0] for row in self.requests()])
