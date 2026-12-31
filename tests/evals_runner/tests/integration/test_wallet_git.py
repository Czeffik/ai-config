"""Verify the standalone profile on a disposable primary Wallet checkout."""

import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import tomllib
import unittest

from infrastructure import java_delivery as java
from infrastructure.artifacts import copy_fixture
from infrastructure.comparison_project import capture, prepare
from infrastructure.experiment_checks import participant_checks
from infrastructure.experiment_codex import command
from infrastructure.wallet_comparison import IMAGE, SETTINGS


class WalletGit(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.binding = prepare(self.root, linked=False)
        self.project = self.binding.project
        self.home = self.root / "private"
        self.scratch = self.root / "scratch"
        self.guidance = self.root / "guidance"
        for folder in (self.home, self.scratch, self.guidance):
            folder.mkdir()

    def settings(self, planning):
        args = command(self.root, self.project, self.guidance, SETTINGS, True, self.scratch, planning)
        return "\n".join(s for s in args if s.startswith(("permissions.wallet.", "shell_environment_policy.")))

    def test_only_implementation_can_advance_the_disposable_main_branch(self):
        # Given real standalone CLI settings for both phases.
        for planning in (True, False):
            settings = tomllib.loads(self.settings(planning))
            profile = settings["permissions"]["wallet"]
            paths = profile["filesystem"]
            git = self.project / ".git"
            # When examining write grants, then metadata stays read-only outside commit paths.
            self.assertFalse(profile["network"]["enabled"])
            self.assertEqual("deny", paths[":root"])
            self.assertEqual("deny", paths[":slash_tmp"])
            self.assertNotEqual("deny", paths.get(":tmpdir"))
            self.assertEqual("read", paths[str(git)])
            self.assertEqual("read", paths[str(self.guidance)])
            self.assertEqual("read" if planning else "write", paths[str(self.project)])
            self.assertEqual("none", settings["shell_environment_policy"]["inherit"])
            writes = {Path(p) for p in paths if paths[p] == "write"}
            if planning:
                self.assertEqual({self.scratch}, writes)
            else:
                self.assertIn(git / "refs/heads/main", writes)
                self.assertIn(git / "index.lock", writes)
                self.assertEqual("read", paths[str(git / "objects/info")])
                self.assertTrue(all(p in (self.scratch, self.project) or p.is_relative_to(git) for p in writes))
                self.assertTrue({git / "config", git / "hooks", git / "HEAD", git / "refs"}.isdisjoint(writes))

    def sandbox(self, script, *, planning=False):
        # Apply the generated filesystem profile and the exact allowlisted shell environment.
        settings = self.settings(planning)
        (self.home / "config.toml").write_text(settings)
        shell = tomllib.loads(settings)["shell_environment_policy"]["set"]
        return subprocess.run(
            [Path.home() / ".local/bin/codex", "sandbox", "-P", "wallet", "--",
             "/usr/bin/env", "-i", *(f"{k}={v}" for k, v in shell.items()), "/bin/sh", "-ec", script],
            cwd=self.project, env={"PATH": "/usr/bin:/bin", "CODEX_HOME": str(self.home),
                                   "HOME": str(self.home), "TMPDIR": str(self.scratch)},
            capture_output=True, text=True, timeout=180,
        )

    @unittest.skipUnless(sys.platform == "darwin" and os.environ.get("AI_WALLET_MACOS") == "1",
                         "requires standalone macOS Codex sandbox, Command Line Tools and local Docker")
    def test_native_sandbox_can_commit_and_run_both_checks_without_editing_git_configuration(self):
        # Given the planner can inspect the repository but cannot write.
        self.assertEqual(0, self.sandbox("git status --short", planning=True).returncode)
        self.assertNotEqual(0, self.sandbox("echo edit >> README.md", planning=True).returncode)
        self.assertNotEqual(0, self.sandbox("git add README.md", planning=True).returncode)
        self.assertNotEqual(0, self.sandbox("echo edit > ../outside").returncode)
        (self.project / ".git/hooks").mkdir(exist_ok=True)
        self.assertNotEqual(0, self.sandbox("echo edit >> .git/config").returncode)
        self.assertNotEqual(0, self.sandbox("echo edit > .git/hooks/pre-commit").returncode)
        copy_fixture(java.FIXTURE / "reference", self.project, java.REFERENCE_FILES, overlay=True)
        endpoint = "unix://" + str(Path.home() / ".docker/run/docker.sock")
        if Path("/var/run/docker.sock").is_socket():
            endpoint = "unix:///var/run/docker.sock"
        # When implementation runs the exact bridge commands and commits twice.
        with participant_checks(self.project, self.scratch, IMAGE, endpoint, time.monotonic() + 150) as instructions:
            commands = re.findall(r"`([^`]+)`", instructions)
            self.assertEqual(2, len(commands))
            result = self.sandbox("\n".join([*commands, "git add src", "git commit -m 'Apply Wallet fixture'",
                                              "echo edit >> README.md", "git add README.md",
                                              "git commit -m 'Document fixture'", "git status --short"]))
        # Then evaluation recognizes the clean deliverable and its history.
        self.assertEqual(0, result.returncode, result)
        self.assertNotIn("Operation not permitted", result.stderr)
        captured = capture(self.binding, self.root / "snapshot")
        self.assertEqual(("delivered", 2, True), (captured["state"], captured["commits"], captured["clean"]))
