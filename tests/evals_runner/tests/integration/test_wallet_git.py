"""Verify the standalone profile on a disposable primary Wallet checkout."""

import json
import os
from pathlib import Path
import re
import sys
import tempfile
import time
import tomllib
import unittest

from fixtures.wallet_definition import wallet_definition
from fixtures.wallet_replay import CHECK_IMAGE
from infrastructure import java_delivery as java
from infrastructure.artifacts import copy_fixture, file_digest
from infrastructure.codex_client import isolated_home
from infrastructure.comparison_project import capture, prepare
from infrastructure.experiment_checks import participant_checks
from infrastructure.experiment_codex import check_reads, command, sandbox
from infrastructure.experiment_run import qualify_codex


class WalletGit(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        definition = wallet_definition()
        self.input = definition["tasks"][0]["inputs"][0]
        self.requested = {"provider": "openai", **definition["executors"][0]["settings"]}
        self.binding = prepare(self.root, source=self.input)
        self.project = self.binding.project
        self.env = self.enterContext(isolated_home(None))
        self.scratch = Path(self.env["TMPDIR"])
        self.guidance = self.root / "guidance"
        self.guidance.mkdir()

    def settings(self, planning):
        args = command(self.root, self.project, self.guidance, self.requested, True, self.scratch, planning)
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
        return sandbox(self.project, self.guidance, self.env, planning, script, timeout=180)

    @unittest.skipUnless(sys.platform == "darwin" and os.environ.get("AI_WALLET_MACOS") == "1",
                         "requires standalone macOS Codex sandbox and Command Line Tools")
    def test_native_reads_use_the_selected_location_and_each_standalone_profile(self):
        # Given private roots both inside and outside the broad temporary-directory deny.
        plan = {"codex_sha256": file_digest(Path.home() / ".local/bin/codex"),
                "config": {"input": self.input},
                "matrix": [{"variant": name} for name in ("plain", "rules", "skills")],
                "variants": {name: {"adapter": name, "requested": self.requested}
                             for name in ("plain", "rules", "skills")}}
        for parent in (Path("/tmp"), Path.home()):
            with self.subTest(parent=parent), tempfile.TemporaryDirectory(dir=parent, prefix="wallet probe ") as temp:
                root = Path(temp).resolve()
                # When exercising just the credential-free control, without live dispatch.
                qualify_codex(root, plan)
                # Then only the verified profiles remain, even where an operator would avoid a live run.
                receipt = root / "codex-preflight.json"
                self.assertEqual([receipt], list(root.iterdir()))
                self.assertEqual({"plain": ["implementation"], "rules": ["implementation"],
                                  "skills": ["planning", "implementation"]},
                                 json.loads(receipt.read_text())["verified_reads"])

    @unittest.skipUnless(sys.platform == "darwin" and os.environ.get("AI_WALLET_MACOS") == "1",
                         "requires standalone macOS Codex sandbox and Command Line Tools")
    def test_native_read_failure_names_the_required_input_without_exposing_the_private_path(self):
        # Given a readable entry point that imports an unreadable rule.
        rules = self.guidance / "rules"
        rules.mkdir()
        (rules / "collaboration.md").write_text("[Requirements](requirements.md)")
        (rules / "requirements.md").touch(mode=0)
        # When probing the prepared checkout, then report the failing phase and file.
        expected = "^Wallet rules implementation sandbox preflight failed to read guidance/rules/requirements.md$"
        with self.assertRaisesRegex(ValueError, expected):
            check_reads(self.binding, self.guidance, "rules", "implementation")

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
        with participant_checks(self.project, self.scratch, CHECK_IMAGE, endpoint, time.monotonic() + 150) as instructions:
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
