"""Run the public experiment protocol against disposable projects and local clients only."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

from infrastructure.artifacts import RUNNER, SUITE


class ExperimentCLI(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.config = json.loads((SUITE / "experiments/java-wallet.json").read_text())
        self.config["rounds"] = 1
        self.path = self.home / "experiment.json"
        self.run_dir = self.home / "private"
        self.env = {"HOME": str(self.home), "PATH": str(self.home), "TMPDIR": str(self.home)}
        (self.home / "git").symlink_to(shutil.which("git"))
        for command in ("codex", "ai-runner"):
            stub = self.home / command
            stub.write_text(f"#!/bin/sh\necho unexpected >> '{self.home}/client.log'\nexit 1\n")
            stub.chmod(0o700)

    def cli(self, *args, status=0):
        self.path.write_text(json.dumps(self.config))
        result = subprocess.run([sys.executable, "-B", RUNNER / "evaluate.py", "experiment", *args], cwd=self.home,
                                text=True, capture_output=True, timeout=900, env=self.env)
        self.assertFalse((self.home / "client.log").exists())
        if status is None:
            self.assertNotEqual(0, result.returncode)
            self.assertEqual("", result.stdout)
            return result.stderr
        self.assertEqual(status, result.returncode, result.stderr)
        return json.loads(result.stdout)

    def offline(self, status=0):
        plan = self.cli("preview", self.path)
        return self.cli("run", self.path, self.run_dir, "--offline", "--expect", plan["plan_sha256"], status=status)

    def docker_failure(self):
        stub = self.home / "docker"
        stub.write_text(f"#!{sys.executable}\n" + """
import sys
if "context" in sys.argv:
    print("unix:///fixture.sock")
elif "inspect" in sys.argv:
    print(sys.argv[-1])
else:
    sys.exit(125)
""")
        stub.chmod(0o700)

    def test_task_matrix_requires_a_pinned_v1_launcher_before_any_attempt(self):
        # Given the default matrix includes both standalone and replacement-based task variants.
        plan = self.cli("preview", self.path)
        self.assertIsNone(plan["task_runtime"]["launcher"])
        # When no compatible runtime was supplied, reject even the first standalone launch.
        error = self.cli("run", self.path, self.run_dir, "--offline", "--expect", plan["plan_sha256"], status=None)
        self.assertIn("AI_CONFIG_WALLET_V1_ROOT", error)
        self.assertFalse(self.run_dir.exists())
        # The evaluator checkout cannot serve as the separate pinned runtime.
        self.env["AI_CONFIG_WALLET_V1_ROOT"] = str(RUNNER.parents[1])
        self.assertIn("pinned", self.cli("preview", self.path, status=None))
        # Standalone-only variants do not depend on either task build.
        self.config["variants"] = self.config["variants"][:2]
        self.assertIsNone(self.cli("preview", self.path)["task_runtime"])

    def test_explicit_mode_and_fresh_fingerprint_are_required_before_dispatch(self):
        # Given a plan with no permission to spend.
        plan = self.cli("preview", self.path)
        self.config["rounds"] = 2
        # When arguments are missing, ambiguous or stale, then no run directory or clients are created.
        for flags in [(), ("--live",), ("--offline", "--live"), ("--live", "--expect", plan["plan_sha256"]),
                      ("--offline", "--expect", plan["plan_sha256"]), ("--liv",), ("--offline", "--publish")]:
            with self.subTest(flags=flags):
                self.cli("run", self.path, self.run_dir, *flags, status=None)
                self.assertFalse(self.run_dir.exists())

    def test_originals_retries_and_unavailable_grades_replay_without_any_client(self):
        # Given one stopped attempt, a clean retry and a dirty delivery with missing accounting.
        self.docker_failure()
        self.config.update(rounds=2, variants=self.config["variants"][:2],
                           retry={"limit": 1, "on": ["no-output"]},
                           fixtures={"r1-1": "no-output", "r1-2": "dirty", "r2-1": "incomplete", "r2-2": "mismatch"})
        # When the local grader fails, then retain every observation and exclude incomparable usage.
        report = self.offline(status=2)
        self.assertEqual(["r1-1", "r1-1-retry1", "r1-2", "r2-1", "r2-2"], report["realized_order"])
        empty, retry, dirty, incomplete, mismatch = report["attempts"]
        self.assertEqual("unchanged", empty["capture"]["state"])
        self.assertEqual("no-output", empty["workflow"]["stop"])
        self.assertIsNone(empty["product"])
        self.assertEqual(empty["id"], retry["retry_of"])
        self.assertEqual("unverified", retry["product"]["status"])
        self.assertTrue(retry["capture"]["clean"])
        self.assertFalse(dirty["capture"]["clean"])
        self.assertEqual(dirty["product"], retry["product"])
        self.assertIsNone(incomplete["usage"]["cost_usd"])
        self.assertEqual(1, mismatch["usage"]["settings_mismatches"])
        self.assertIsNone(report["summary"]["plain"]["cost_usd"])
        # And replay needs no Docker or Git and cannot silently accept an altered candidate packet.
        markdown = (self.run_dir / "report.md").read_bytes()
        self.env["PATH"] = "/nonexistent"
        self.assertEqual(report, self.cli("collect", self.run_dir, status=2))
        self.assertEqual(markdown, (self.run_dir / "report.md").read_bytes())
        handoff = self.run_dir / retry["id"] / "candidate/handoff.txt"
        handoff.write_text("Another delivery")
        self.assertIn("handoff changed", self.cli("collect", self.run_dir, status=None))

    def test_timeout_preserves_patch_and_tampering_blocks_grading(self):
        # Given an actual stalled process and a changed public oracle.
        self.docker_failure()
        self.config.update(variants=self.config["variants"][:2], fixtures={"r1-1": "timeout", "r1-2": "tampered"})
        self.config["budgets"]["call_seconds"] = 5
        # When the harness stops the process group and freezes both candidates.
        stopped, tampered = self.offline(status=2)["attempts"]
        # Then the patch and failed workflow remain separate from invalid inputs.
        self.assertEqual("timeout", stopped["workflow"]["stop"])
        self.assertEqual("delivered", stopped["capture"]["state"])
        self.assertEqual("fail", stopped["release"]["gates"]["workflow"])
        self.assertEqual("invalid", tampered["capture"]["state"])
        self.assertIsNone(tampered["product"])

    @unittest.skipUnless(os.environ.get("AI_WALLET_DOCKER") == "1", "requires local Wallet image, JARs and built task CLI")
    def test_matched_reference_grades_task_roles_and_synthetic_acceptance(self):
        # Given the real task CLI and JDK, a permuted starting label and a failed original.
        self.env.update({key: os.environ[key] for key in ("HOME", "DOCKER_CONFIG", "DOCKER_CONTEXT",
                                                         "AI_CONFIG_WALLET_V1_ROOT", "AI_CONFIG_JAVA_LIBS", "GRADLE_USER_HOME") if key in os.environ})
        self.env["PATH"] = str(self.home) + os.pathsep + os.environ["PATH"]
        self.config.update(retry={"limit": 1, "on": ["no-output"]}, fixtures={"r1-1": "no-output", "r1-2": "dirty"})
        self.config["variants"][0]["name"] = "parallel-label"
        self.config["variants"][4]["name"] = "plain-label"
        # When both real task recipes and the standalone sessions receive the same patch.
        runtime = self.cli("preview", self.path)["task_runtime"]
        self.assertEqual("a781e5cc3975069743be91155b3d173c72fa4e6d", runtime["revision"])
        self.assertEqual(str(Path(self.env["AI_CONFIG_WALLET_V1_ROOT"]) / "bin/ai-runner"), runtime["launcher"])
        result = self.offline()
        empty, retry, dirty, skills, serial, parallel = result["attempts"]
        # Then workflow and labels do not change the anonymous grade.
        self.assertEqual("pass", retry["product"]["status"])
        self.assertEqual(4, skills["usage"]["calls"])
        for row in (dirty, skills, serial, parallel):
            self.assertEqual(retry["capture"]["snapshot_sha256"], row["capture"]["snapshot_sha256"])
            self.assertEqual(retry["product"], row["product"])
        for task in (serial, parallel):
            self.assertEqual("ready", task["workflow"]["stage"])
            self.assertEqual("unverified", task["release"]["status"])
            self.assertEqual(4, task["usage"]["calls"])
            self.assertEqual(124, task["usage"]["input"])
            evidence = self.run_dir / task["id"] / "task"
            self.assertEqual(4, len((evidence / "dispatch.jsonl").read_text().splitlines()))
            self.assertEqual(4, len((evidence / "wallet-roles.jsonl").read_text().splitlines()))
            checkpoints = [json.loads((evidence / f"{action}.stdout.json").read_text())
                           for action in ("plan", "approve", "execute", "report")]
            report = checkpoints[-1]
            self.assertTrue(Path(report["worktree"]).is_dir())
            launcher = result["plan"]["variants"][task["variant"]]["launcher"]
            for checkpoint in checkpoints:
                self.assertEqual(launcher, checkpoint["launcher"])
                self.assertEqual(report["ref"], checkpoint["ref"])
                self.assertEqual(report["guidanceDigest"], checkpoint["guidanceDigest"])
            self.assertRegex(report["guidanceDigest"], r"^sha256:[0-9a-f]{64}$")
            self.assertEqual(["planning", "plan-review", "implementing", "code-review"],
                             [call["guidance"]["phase"] for call in report["calls"]])
            self.assertEqual(["runner"], [change["guidance"]["role"] for change in report["changes"]])
            for field in [call["guidance"] for call in report["calls"]] + [report["changes"][0]["guidance"]]:
                for key in ("templateDigest", "deliveredDigest"):
                    self.assertRegex(field[key], r"^sha256:[0-9a-f]{64}$")
        # And a synthetic independent decision includes spending on both original and retry.
        path = self.run_dir / retry["id"] / "assessment.json"
        form = json.loads(path.read_text())
        form.update(reviewer="synthetic assessor", independent=True)
        for criterion in form["criteria"].values():
            criterion.update(status="pass", evidence="Synthetic review of the exact control")
        path.write_text(json.dumps(form))
        self.env["PATH"] = "/nonexistent"
        approved = self.cli("collect", self.run_dir)
        summary = approved["summary"][empty["variant"]]
        self.assertEqual(1, summary["accepted"])
        self.assertEqual("0.000262", summary["cost_per_accepted_usd"])
        self.assertEqual(approved, json.loads((self.run_dir / "report.json").read_text()))
        self.assertEqual(approved, self.cli("collect", self.run_dir))
        # And a later failed regrade cannot erase the previously verified receipts.
        self.assertIn("Previous grades preserved", self.cli("collect", self.run_dir, "--regrade", status=None))
        self.assertEqual(approved, self.cli("collect", self.run_dir))
