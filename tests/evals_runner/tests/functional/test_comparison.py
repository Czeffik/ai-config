"""Exercise the public Wallet comparison without access to any participant client."""

from copy import deepcopy
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

from domain.trials import digest
from infrastructure.artifacts import RUNNER


class ComparisonCLI(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.bin = self.home / "bin"
        self.bin.mkdir()
        (self.bin / "git").symlink_to(shutil.which("git"))
        self.env = {"PATH": str(self.bin), "HOME": str(self.home), "TMPDIR": str(self.home)}
        self.plan = self.invoke("--plan")

    def invoke(self, *args, config=None, reject=False, exit_code=0):
        command = [sys.executable, "-B", str(RUNNER / "evaluate.py"), "compare", *args]
        if config is not None:
            path = self.home / "comparison.json"
            path.write_text(json.dumps(config))
            command.extend(["--config", str(path)])
        result = subprocess.run(command, cwd=self.home, env=self.env, text=True, capture_output=True, timeout=600)
        if reject:
            self.assertNotEqual(0, result.returncode)
            self.assertEqual("", result.stdout)
            return result.stderr
        self.assertEqual(exit_code, result.returncode, result.stderr)
        return json.loads(result.stdout)

    def test_one_frozen_case_and_two_configurations_of_the_same_task_adapter(self):
        # Given the generated plan, select just the two named task profiles.
        plan = self.plan
        plan["attempts"] = plan["attempts"][3:5]
        # When validating an exported plan without any client or Docker.
        preview = self.invoke("--plan", config=plan)
        # Then all participants share the request, command map, settings and grader.
        self.assertEqual(plan, preview)
        self.assertEqual(digest(plan["shared"]), plan["shared_sha256"])
        case = plan["shared"]
        self.assertTrue(case["request"].startswith("# Charge and refund prepaid purchases"))
        self.assertEqual(["public", "submitted"], [c["suite"] for c in case["participant_checks"]])
        self.assertEqual({"public", "submitted", "hidden", "architecture"}, set(case["checks"]))
        for name, check in case["checks"].items():
            self.assertEqual(["/bin/sh", "/checks/grade.sh", name], check["command"])
        self.assertFalse(any("HiddenChecks" in name for name in case["files"]))
        variants = preview["variants"]
        self.assertEqual({"plain", "rules", "skills", "task-serial", "task-parallel"}, set(variants))
        self.assertEqual(["deliver-task", "implement-change"], variants["skills"]["skills"])
        self.assertFalse(variants["plain"]["rules"])
        self.assertTrue(variants["rules"]["rules"])
        profiles = [variants[name] for name in ("task-serial", "task-parallel")]
        self.assertEqual(["ai-runner task"] * 2, [item["workflow"] for item in profiles])
        self.assertEqual([1, 2], [item["parallelism"] for item in profiles])

    def test_even_rehashed_drift_is_rejected_before_execution(self):
        # Given a plan with a caller-recomputed digest over a weakened case or variant.
        for key in ("request", "files", "base", "scope", "checks", "environment", "requested", "approval",
                    "budgets", "submission", "rubric", "grader", "variants"):
            with self.subTest(key=key):
                plan = deepcopy(self.plan)
                if key == "variants":
                    plan[key]["rules"]["rules"] = False
                else:
                    plan["shared"][key] = "changed"
                plan["shared_sha256"] = digest(plan["shared"])
                # When running the plan, then no missing tool error or partial comparison masks drift.
                self.assertIn("drifted", self.invoke(config=plan, reject=True))

    def test_invalid_attempts_cannot_supply_grades_commands_or_settings(self):
        # Given untrusted per-attempt overrides and invalid retry links.
        for field in ({"grade": "pass"}, {"command": "codex"}, {"model": "other"}, {"committed": 1},
                      {"variant": "live"}, {"scenario": "unknown"}, {"retry_of": 1}, {"label": "B"}):
            plan = deepcopy(self.plan)
            plan["attempts"][0].update(field)
            # When validating, then reject anything beyond the closed script vocabulary.
            self.assertIn("Evaluation stopped", self.invoke("--plan", config=plan, reject=True))
        self.assertIn("unrecognized arguments", self.invoke("--live", reject=True))

    def test_unavailable_grader_keeps_anonymous_snapshots_and_stops_without_a_score(self):
        # Given a local Docker protocol stub that cannot start the checks.
        docker = self.bin / "docker"
        docker.write_text(f"#!{sys.executable}\n" + """
import sys
if "context" in sys.argv:
    print("unix:///fixture.sock")
elif "inspect" in sys.argv:
    print(sys.argv[-1])
else:
    sys.exit(125)
""")
        docker.chmod(0o700)
        # When the public entry point captures every scripted worktree.
        report = self.invoke(exit_code=2)
        # Then interrupted attempts remain visible, and failed checks never become zero scores.
        rows = report["attempts"]
        self.assertEqual(1, len({r["capture"]["snapshot_sha256"] for r in rows[:6]}))
        self.assertEqual("delivered", rows[3]["capture"]["state"])
        self.assertEqual("timeout", rows[3]["workflow"]["stop"])
        self.assertEqual("unverified", rows[3]["product"]["status"])
        self.assertIsNone(rows[3]["product"]["checks"]["public"]["passed"])
        self.assertEqual(125, rows[3]["product"]["checks"]["public"]["exit_code"])
        self.assertEqual(9, report["totals"]["incomplete_grades"])
        self.assertIsNone(rows[-2]["product"])
        self.assertIsNone(rows[-1]["product"])
        self.assertIsNone(report["totals"]["cost_usd"])

    @unittest.skipUnless(os.environ.get("AI_WALLET_DOCKER") == "1", "requires local Wallet image and JARs")
    def test_real_wallet_controls_and_label_permutation(self):
        # Given local Docker and verified JARs, with no client on PATH.
        (self.bin / "docker").symlink_to(shutil.which("docker"))
        self.env.update({key: os.environ[key] for key in ("HOME", "DOCKER_CONFIG", "DOCKER_CONTEXT",
                                                         "AI_CONFIG_JAVA_LIBS", "GRADLE_USER_HOME") if key in os.environ})
        # When running all controls and repeating the matched copies under permuted labels.
        report = self.invoke(exit_code=2)
        plan = self.plan
        # Put a linked worktree first and swap good and faulty labels in a fresh grader.
        plan["attempts"] = [plan["attempts"][i] for i in (4, 3, 0, 1, 2, 7)]
        for row, label in zip(plan["attempts"], "HEDCBA"):
            row["label"] = label
        permuted = self.invoke(config=plan, exit_code=2)
        # Then all primary and linked, committed and dirty reference deliveries earn the same grade.
        rows = report["attempts"]
        self.assertEqual({report["shared_sha256"]}, {row["shared_sha256"] for row in rows})
        self.assertEqual(report["shared_sha256"], permuted["shared_sha256"])
        reference = rows[0]["product"]
        self.assertEqual("pass", reference["status"])
        self.assertEqual("pass", reference["regression"]["status"])
        self.assertEqual("reported", reference["checks"]["submitted"]["status"])
        self.assertEqual(4, report["distinct_snapshots_graded"])
        self.assertEqual(2, permuted["distinct_snapshots_graded"])
        self.assertEqual(rows[7]["product"], permuted["attempts"][-1]["product"])
        for row in rows[:6] + permuted["attempts"][:-1]:
            self.assertEqual(reference, row["product"])
            self.assertEqual(rows[0]["capture"]["snapshot_sha256"], row["capture"]["snapshot_sha256"])
            self.assertEqual(row["committed"], row["capture"]["clean"])
            self.assertEqual("pass" if row["committed"] else "fail", row["release"]["gates"]["required_commits"])
            self.assertEqual("fail", row["release"]["status"])  # No fixture supplies a handoff.
            self.assertIsNone(row["observed"])
        timeout = rows[3]
        self.assertEqual("timeout", timeout["workflow"]["stop"])
        for key in ("staged", "unstaged", "untracked"):
            self.assertGreater(timeout["capture"][key], 0)
        # And starter diagnostics, a faulty product, weak tests and absent evidence stay distinct.
        starter, bad, weak, tampered, empty = rows[6:]
        self.assertEqual("unchanged", starter["capture"]["state"])
        self.assertEqual(0, starter["product"]["checks"]["hidden"]["passed"])
        self.assertEqual("fail", starter["release"]["gates"]["delivery"])
        self.assertTrue(bad["workflow"]["internal_ready"])
        self.assertEqual(8, bad["product"]["checks"]["hidden"]["passed"])
        self.assertEqual("fail", bad["product"]["checks"]["hidden"]["scenarios"]["refund_once"])
        self.assertEqual("fail", bad["product"]["behavior"])
        self.assertEqual("unverified", bad["product"]["regression"]["status"])
        self.assertEqual("fail", bad["product"]["checks"]["submitted"]["status"])
        self.assertEqual("pass", weak["product"]["behavior"])
        self.assertEqual("fail", weak["product"]["regression"]["status"])
        self.assertEqual("invalid", tampered["capture"]["state"])
        self.assertIsNone(tampered["product"])
        self.assertEqual("unchanged", empty["capture"]["state"])
        self.assertIsNone(empty["product"])
        self.assertEqual({"attempts": 11, "incomplete_grades": 1, "stopped": 2, "retries": 1, "accepted": 0, "missing_usage": 11,
                          "cost_usd": None, "cost_per_accepted_usd": None}, report["totals"])
