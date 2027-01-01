"""Exercise the Wallet skill's preparation command without a launcher or model client."""

import json
from pathlib import Path
import shlex
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest

from infrastructure.artifacts import RUNNER
from infrastructure.experiment_plan import prepare_guidance


class WalletExperimentRecipe(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        (self.home / "git").symlink_to(shutil.which("git"))
        client = self.home / ".local/bin/codex"
        client.parent.mkdir(parents=True)
        marker = shlex.quote(str(self.home / "model-started"))
        client.write_text(f"#!/bin/sh\nprintf 'started\\n' > {marker}\n")
        client.chmod(0o700)
        self.series = self.home / "wallet series"

    def command(self, *args):
        return subprocess.run(
            [sys.executable, "-B", RUNNER / "evaluate.py", "experiment", "prepare", self.series, *args],
            cwd=self.home, env={"PATH": str(self.home), "HOME": str(self.home)},
            capture_output=True, text=True, timeout=30,
        )

    def prepare(self, *args):
        result = self.command(*args)
        self.assertEqual(0, result.returncode, result.stderr)
        summary = json.loads(result.stdout)
        plans = []
        for block in ("workflows", "models"):
            config = json.loads((self.series / f"{block}.json").read_text())
            path = self.series / f"{block}.preview.json"
            self.assertEqual(0, stat.S_IMODE(path.stat().st_mode) & 0o077)
            plan = json.loads(path.read_text())
            self.assertEqual(config, plan["config"])
            self.assertEqual(plan["plan_sha256"], summary[block]["plan_sha256"])
            self.assertEqual(plan["planned_attempts"], summary[block]["planned_attempts"])
            self.assertEqual(plan["planned_attempts"], plan["max_attempts"])
            self.assertIsNone(plan["task_runtime"]["launcher"])
            plans.append(plan)
        self.assertEqual(0, stat.S_IMODE(self.series.stat().st_mode) & 0o077)
        self.assertFalse((self.home / "model-started").exists())
        return plans

    def test_default_previews_match_across_the_seven_original_arms(self):
        # When preparing the default comparison through the CLI.
        workflows, models = self.prepare()

        # Then all workflow arms use Terra, with Sol and Astra in a separate two-planner block.
        self.assertEqual(["plain", "rules", "skills", "serial", "parallel", "sol", "astra"],
                         [*workflows["variants"], *models["variants"]])
        variants = [*workflows["variants"].values(), *models["variants"].values()]
        self.assertEqual([None, None, None, 1, 2, 2, 2], [variant["parallelism"] for variant in variants])
        self.assertEqual(["gpt-6.1-terra"] * 5 + ["gpt-6.2-sol", "gpt-6.3-astra"],
                         [variant["requested"]["model"] for variant in variants])
        self.assertEqual({("low", "default")}, {(v["requested"]["effort"], v["requested"]["service_tier"])
                                                for v in variants})
        self.assertEqual([5, 2], [plan["planned_attempts"] for plan in (workflows, models)])
        for field in ("shared_sha256", "grader_sha256", "price_sha256", "runtime_sha256"):
            self.assertEqual(workflows[field], models[field])
        self.assertEqual({"attempt_seconds": 1800, "call_seconds": 1200, "task_calls": 20,
                          "task_token_threshold": None}, workflows["config"]["budgets"])
        # And two planning rounds and two repairs per step still leave room for every review.
        for variant in variants:
            if variant["adapter"] == "task":
                recipe = variant["recipe"]
                self.assertEqual((1, 2, 20), (recipe["planRevisions"], recipe["corrections"], recipe["maxCalls"]))
        self.assertEqual({"date": "2026-12-28", "rates": {
            "gpt-6.1-terra": {"uncached_input": "1", "cached_input": "0.05", "output": "5"},
            "gpt-6.2-sol": {"uncached_input": "2", "cached_input": "0.10", "output": "10"},
            "gpt-6.3-astra": {"uncached_input": "8", "cached_input": "0.40", "output": "40"},
        }}, workflows["config"]["price"])

    def test_both_blocks_pin_autonomous_approval_and_keep_operator_inputs_private(self):
        # When preparing the shipped blocks, then both freeze the same operator and approval policy.
        workflows, models = self.prepare()
        for plan in (workflows, models):
            for layer in (plan["config"], plan["shared"]):
                self.assertEqual({"responder": "wallet-operator", "max_revisions": 2}, layer["operator"])
                self.assertEqual({"task_plan": "delegated", "skills_plan": "delegated", "human_release": False},
                                 layer["approval"])
            self.assertNotIn("src/test/java/SubmissionTests.java", plan["shared"]["files"])

        skills = workflows["variants"]["skills"]
        self.assertEqual("delegated", skills["skills_plan"])
        self.assertEqual(["define-task", "implement-change"], skills["skills"])
        self.assertIn("independent review and delegated plan approval", skills["prompt"])

        # And only the planning variants know how to raise a business question.
        for name, variant in {**workflows["variants"], **models["variants"]}.items():
            with self.subTest(variant=name):
                prompt = variant["prompt"]
                self.assertEqual(variant["adapter"] in ("skills", "task"), "unresolved business choices" in prompt)
                for private_input in ("wallet-operator", "wallet-experiment", "scenario-answers.md", "decisions.json",
                                      "wallet-workflows.json", "wallet-models.json", "HiddenChecks.java",
                                      "grader_sha256", "planned_attempts"):
                    self.assertNotIn(private_input, prompt)
                guidance = self.home / name
                prepare_guidance(guidance, variant["adapter"], variant["requested"])
                self.assertFalse((guidance / "skills/wallet-experiment").exists())
                self.assertEqual([], list(guidance.rglob("scenario-answers.md")))

    def test_wallet_recipe_binds_editable_files_separately_from_planning_context(self):
        # When preparing a matched preview, then native recipes pin the grader's editable scope.
        workflows, _ = self.prepare()
        shared = workflows["shared"]
        variant = workflows["variants"]["serial"]
        recipe = variant["recipe"]
        self.assertNotIn("planningMode", recipe)
        self.assertEqual({
            "files": shared["scope"]["editable"],
            "trees": [{"root": root, "extension": ".java"} for root in shared["scope"]["java_roots"]],
            "readOnly": shared["scope"]["immutable"],
        }, recipe["editPolicy"])
        self.assertIn("src/test/java/PublicChecks.java", [path for group in recipe["scope"] for path in group["files"]])
        self.assertNotIn("src/test/java/SubmissionTests.java", shared["files"])
        for variant in workflows["variants"].values():
            self.assertIn("Temurin JDK 25", variant["prompt"])
            self.assertIn("--release 21", variant["prompt"])
            self.assertIn("external grader", variant["prompt"])
            self.assertIn("SubmissionTests must check the production architecture", variant["prompt"])
            self.assertIn("cycles between packages, including subpackages of the same layer", variant["prompt"])
            self.assertIn("opening credit equals the balance plus all still-paid amounts", variant["prompt"])
            self.assertIn("Each refund must fit independently", variant["prompt"])
            self.assertIn("40 cents", variant["prompt"])
            self.assertIn("45 cents", variant["prompt"])
            self.assertIn("5 cents still paid", variant["prompt"])
            self.assertIn("deny updates to an existing regular wallet", variant["prompt"])
            self.assertIn("retry and replay the same command", variant["prompt"])
            self.assertIn("skipped or unenforced denial is unverified", variant["prompt"])
            replay = shared["planning_context"]["replay"]
            self.assertIn(json.dumps(replay), variant["prompt"])
            self.assertIn('java on PATH with -cp System.getProperty("product") and desk.Main', replay)
            self.assertIn("An absolute Java path bypasses observation", replay)
            self.assertIn("replay the original pay after refund", replay)
            self.assertIn("exit 0, refunded on stdout, empty stderr and unchanged bytes", replay)
            self.assertIn("Refunded CLI replay not observed", replay)
            self.assertIn("before final review", replay)
        self.assertIn("first increment", workflows["variants"]["serial"]["prompt"])
        self.assertIn("who owns", workflows["variants"]["serial"]["prompt"])

    def test_round_count_rotates_both_blocks_and_refuses_to_replace_saved_plans(self):
        # When preparing two rounds, then each block rotates its second round independently.
        workflows, models = self.prepare("--rounds", "2")
        self.assertEqual(["rules", "skills", "serial", "parallel", "plain"],
                         [entry["variant"] for entry in workflows["matrix"] if entry["round"] == 2])
        self.assertEqual(["astra", "sol"], [entry["variant"] for entry in models["matrix"] if entry["round"] == 2])
        self.assertEqual([10, 4], [plan["planned_attempts"] for plan in (workflows, models)])

        # When reusing that destination, then the original plans remain intact.
        result = self.command()
        self.assertNotEqual(0, result.returncode)
        self.assertEqual(workflows, json.loads((self.series / "workflows.preview.json").read_text()))
        self.assertEqual(models, json.loads((self.series / "models.preview.json").read_text()))

    def test_invalid_rounds_and_git_destinations_produce_no_artifacts(self):
        # When the count is outside the runner's bounds, then no series is created.
        for rounds in ("0", "1001"):
            result = self.command("--rounds", rounds)
            self.assertNotEqual(0, result.returncode)
            self.assertIn("1..1000", result.stderr)
            self.assertFalse(self.series.exists())

        # When the destination is inside a checkout, then the same refusal applies.
        (self.home / ".git").mkdir()
        result = self.command()
        self.assertNotEqual(0, result.returncode)
        self.assertIn("outside Git checkouts", result.stderr)
        self.assertFalse(self.series.exists())
