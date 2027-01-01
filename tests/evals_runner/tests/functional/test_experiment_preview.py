"""Verify the plan through the same public interface used for later dispatch."""

import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

from domain.trials import digest
from fixtures.wallet_definition import authored, workflow_config
from infrastructure.artifacts import REPO, RUNNER, SUITE


class ExperimentPreview(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        (self.home / "git").symlink_to(shutil.which("git"))
        self.config = workflow_config()

    def preview(self, *args, reject=False):
        config = self.home / "config.json"
        config.write_text(json.dumps(authored(self.config)))
        result = subprocess.run([sys.executable, "-B", RUNNER / "evaluate.py", "preview", config, *args],
                                cwd=self.home, env={"PATH": str(self.home), "HOME": str(self.home)},
                                text=True, capture_output=True, timeout=30)
        if reject:
            self.assertNotEqual(0, result.returncode)
            self.assertEqual("", result.stdout)
            return result.stderr
        self.assertEqual(0, result.returncode, result.stderr)
        return json.loads(result.stdout)

    def test_preview_freezes_actual_material_without_docker_or_clients(self):
        # Given PATH contains Git alone.
        plan = self.preview()
        # When repeating and selecting the two task profiles with different labels.
        self.assertEqual(plan, self.preview())
        self.config["variants"] = self.config["variants"][3:]
        self.config["variants"][0]["name"] = "another"
        subset = self.preview()
        # Then labels and schedules change the plan, while the case and role inputs stay fixed.
        self.assertEqual(15, plan["planned_attempts"])
        self.assertEqual(6, subset["planned_attempts"])
        self.assertNotEqual(plan["plan_sha256"], subset["plan_sha256"])
        self.assertEqual(plan["shared_sha256"], digest(subset["shared"]))
        serial = plan["variants"]["serial"]
        self.assertEqual(serial, subset["variants"]["another"])
        revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=REPO, text=True).strip()
        self.assertEqual(revision, plan["task_runtime"]["revision"])
        self.assertIsNone(plan["task_runtime"]["launcher"])
        self.assertIsNone(serial["task_settings"])
        models = subprocess.check_output(["git", "show", f"{revision}:config/models.json"], cwd=REPO)
        self.assertEqual({"revision": revision, "path": "config/models.json",
                          "digest": "sha256:" + hashlib.sha256(models).hexdigest()}, serial["launcher"])
        self.assertEqual(serial["launcher"], plan["variants"]["parallel"]["launcher"])
        self.assertNotIn("launcher", plan["variants"]["plain"])
        recipe = serial["recipe"]
        self.assertEqual(dict(recipe, parallel=2), plan["variants"]["parallel"]["recipe"])
        self.assertEqual(9, len(recipe["models"]))
        scope = {path: group["subjects"] for group in recipe["scope"] for path in group["files"]}
        self.assertEqual(set(plan["shared"]["files"]), set(scope))
        self.assertIn("domain", scope["src/main/java/desk/domain/WalletService.java"])
        self.assertIn("entry-point", scope["src/main/java/desk/interfaces/Cli.java"])
        self.assertIn("adapter", scope["src/main/java/desk/infrastructure/FileWallet.java"])
        self.assertIn("documents", scope["README.md"])
        self.assertIn("complete-flow", scope["src/test/java/PublicChecks.java"])
        context = plan["shared"]["planning_context"]
        self.assertIn("complete CI", context["verification"])
        self.assertEqual(plan["shared"]["files"]["README.md"], hashlib.sha256(context["starter_readme"].encode()).hexdigest())
        self.assertEqual(["public", "submitted"], [s["id"] for s in recipe["environment"]["suites"]])
        self.assertEqual(["public", "submitted"], [argv[-1] for argv in recipe["checks"]])
        self.assertEqual(5, len({v["variant_sha256"] for v in plan["variants"].values()}))
        for variant in plan["variants"].values():
            self.assertIn(json.dumps(context, sort_keys=True), variant["prompt"])
            self.assertIn(plan["shared"]["request"], variant["prompt"])
            self.assertIn("PublicChecks", variant["prompt"])
            self.assertNotIn("HiddenChecks", variant["prompt"])
        self.assertEqual(plan["plan_sha256"], digest({k: v for k, v in plan.items() if k != "plan_sha256"}))

    def test_preview_fingerprints_the_client_without_invoking_it(self):
        # Given a previously absent executable with a visible invocation side effect.
        client = self.home / ".local/bin/codex"
        self.assertIsNone(self.preview()["codex_sha256"])
        client.parent.mkdir(parents=True)
        client.write_text("#!/bin/sh\necho called > " + str(self.home / "marker"))
        client.chmod(0o700)
        # When the binary changes, then the plan changes without running the client.
        earlier = self.preview()
        client.write_text(client.read_text() + "\n")
        self.assertNotEqual(earlier["plan_sha256"], self.preview()["plan_sha256"])
        self.assertFalse((self.home / "marker").exists())

    def test_reject_live_and_commands_in_preview(self):
        # Given a preview, when a caller tries to add permissions, then reject at both boundaries.
        self.assertIn("unrecognized arguments", self.preview("--live", reject=True))
        self.config["environment"]["setup"] = [["make"]]
        self.assertIn("no setup", self.preview(reject=True))


class ExperimentCommands(unittest.TestCase):
    def test_only_the_four_experiment_actions_are_supported(self):
        # Given the public entry point and no other evaluator scripts.
        self.assertEqual(["evaluate.py"], sorted(p.name for p in RUNNER.glob("*.py")))
        command = [sys.executable, "-B", RUNNER / "evaluate.py"]
        help_text = subprocess.check_output([*command, "--help"], text=True)
        self.assertIn("{draft,preview,run,collect}", help_text)
        # When using a retired invocation, then argument parsing stops before any work.
        for args in ([], ["--live"], ["--plan"], ["--collect", "run"], ["experiment", "prepare"],
                     ["compare"], ["matrix"], ["delivery"], ["results"]):
            with self.subTest(args=args):
                result = subprocess.run([*command, *args], text=True, capture_output=True, timeout=10)
                self.assertEqual(2, result.returncode, result.stderr)
                self.assertEqual("", result.stdout)
