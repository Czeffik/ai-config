"""Preview the shipped Wallet definition without a launcher or model client."""

import json
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import tempfile
import unittest

from domain.trials import digest
from fixtures.wallet_definition import WALLET, wallet_definition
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

    def command(self, *args, definition=WALLET):
        before = set(self.home.rglob("*"))
        result = subprocess.run(
            [sys.executable, "-B", RUNNER / "evaluate.py", "preview", definition, *args],
            cwd=self.home, env={"PATH": str(self.home), "HOME": str(self.home)},
            capture_output=True, text=True, timeout=30,
        )
        self.assertFalse((self.home / "model-started").exists())
        self.assertEqual(before, set(self.home.rglob("*")))
        return result

    def preview(self, *args, definition=WALLET):
        result = self.command(*args, definition=definition)
        self.assertEqual(0, result.returncode, result.stderr)
        return json.loads(result.stdout)

    def blocks(self, summary, *, definition=WALLET):
        self.assertEqual("wallet", summary["experiment"])
        self.assertEqual(str(definition.parent.resolve()), summary["report_owner"])
        plans = summary["blocks"]
        self.assertEqual(["workflows", "models"], [plan["config"]["block"] for plan in plans])
        self.assertEqual(summary["planned_attempts"], sum(plan["planned_attempts"] for plan in plans))
        for plan in plans:
            self.assertEqual(plan["planned_attempts"], plan["max_attempts"])
            self.assertIsNone(plan["task_runtime"]["launcher"])
            self.assertEqual(plan["plan_sha256"], digest({k: v for k, v in plan.items() if k != "plan_sha256"}))
        return plans

    def definition_with_rounds(self, rounds):
        definition = wallet_definition()
        definition["execution"]["rounds"] = rounds
        path = self.home / "experiment.json"
        path.write_text(json.dumps(definition), encoding="utf-8")
        return path

    def test_default_previews_match_across_the_seven_original_arms(self):
        # Given the shipped definition leaves the round count at its default.
        self.assertNotIn("rounds", wallet_definition()["execution"])

        # When previewing the comparison through the CLI.
        summary = self.preview()
        workflows, models = self.blocks(summary)

        # Then all workflow arms use Terra, with Sol and Astra in a separate two-planner block.
        self.assertEqual(["plain", "rules", "skills", "serial", "parallel", "sol", "astra"],
                         [*workflows["variants"], *models["variants"]])
        variants = [*workflows["variants"].values(), *models["variants"].values()]
        self.assertEqual(["plain", "rules", "skills", "task", "task", "task", "task"],
                         [variant["adapter"] for variant in variants])
        self.assertEqual(["primary"] * 3 + ["linked"] * 4, [variant["worktree"] for variant in variants])
        self.assertEqual([None, None, None, 1, 2, 2, 2], [variant["parallelism"] for variant in variants])
        self.assertEqual(["gpt-6.1-terra"] * 5 + ["gpt-6.2-sol", "gpt-6.3-astra"],
                         [variant["requested"]["model"] for variant in variants])
        self.assertEqual({("openai", "low", "default")},
                         {(v["requested"]["provider"], v["requested"]["effort"], v["requested"]["service_tier"])
                          for v in variants})
        self.assertEqual(7, summary["planned_attempts"])
        self.assertEqual([5, 2], [plan["planned_attempts"] for plan in (workflows, models)])
        for plan in (workflows, models):
            self.assertEqual(1, plan["config"]["rounds"])
            self.assertEqual(list(plan["variants"]), [entry["variant"] for entry in plan["matrix"]])
            self.assertEqual({1}, {entry["round"] for entry in plan["matrix"]})
            self.assertEqual({"limit": 0, "on": []}, plan["config"]["retry"])
        shared = workflows["shared"]
        self.assertEqual("b5b46d80fee08efe6e3747ee41099641bc3fc920", shared["base"])
        self.assertEqual("7049cf1969a5c8751ecf881f9d3d7da9ae0dc4e0", shared["tree"])
        self.assertEqual("cfa394b735d5a2ae9e251fd205832617606c2ddd017fa00751402aee53ea52ed",
                         shared["files"]["TASK.md"])
        for field in ("shared_sha256", "grader_sha256", "price_sha256", "runtime_sha256"):
            self.assertEqual(workflows[field], models[field])
        self.assertEqual({"attempt_seconds": 1800, "call_seconds": 1200, "task_calls": 20,
                          "task_token_threshold": None}, workflows["config"]["budgets"])
        # And two planning rounds and two repairs per step still leave room for every review.
        roles = {"planner", "detailPlanner", "planReviewer", "implementer", "corrector", "codeReviewer",
                 "finalReviewer", "testDrafter", "subjectDrafter"}
        for variant in variants:
            if variant["adapter"] == "task":
                recipe = variant["recipe"]
                self.assertEqual((1, 2, 20), (recipe["planRevisions"], recipe["corrections"], recipe["maxCalls"]))
                model = {"model": variant["requested"]["model"], "effort": "low"}
                self.assertEqual(dict.fromkeys(roles, model), recipe["models"])
        self.assertEqual({"date": "2026-12-28", "rates": {
            "gpt-6.1-terra": {"uncached_input": "1", "cached_input": "0.05", "output": "5"},
            "gpt-6.2-sol": {"uncached_input": "2", "cached_input": "0.10", "output": "10"},
            "gpt-6.3-astra": {"uncached_input": "8", "cached_input": "0.40", "output": "40"},
        }}, workflows["config"]["price"])

    def test_both_blocks_pin_autonomous_approval_and_keep_operator_inputs_private(self):
        # When previewing the shipped blocks, then both freeze the same operator and approval policy.
        workflows, models = self.blocks(self.preview())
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
                for private_input in ("wallet-operator", "wallet-experiment", "define-experiment",
                                      "scenario-answers.md", "decisions.json",
                                      "experiment.json", "report-template.md", "HiddenChecks.java",
                                      "grader_sha256", "planned_attempts"):
                    self.assertNotIn(private_input, prompt)
                guidance = self.home / name
                prepare_guidance(guidance, variant["adapter"], variant["requested"])
                self.assertFalse((guidance / "skills/wallet-experiment").exists())
                self.assertFalse((guidance / "skills/define-experiment").exists())
                self.assertEqual([], list(guidance.rglob("scenario-answers.md")))

    def test_wallet_recipe_binds_editable_files_separately_from_planning_context(self):
        # When previewing the workflow block, then native recipes pin the grader's editable scope.
        workflows = self.preview("--block", "workflows")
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

    def test_round_count_rotates_both_blocks_and_each_can_be_previewed_on_its_own(self):
        # Given a disposable copy with two explicit rounds.
        definition = self.definition_with_rounds(2)
        original = definition.read_bytes()

        # When previewing both blocks, then each rotates its second round independently.
        summary = self.preview(definition=definition)
        workflows, models = self.blocks(summary, definition=definition)
        self.assertEqual(14, summary["planned_attempts"])
        self.assertEqual(["rules", "skills", "serial", "parallel", "plain"],
                         [entry["variant"] for entry in workflows["matrix"] if entry["round"] == 2])
        self.assertEqual(["astra", "sol"], [entry["variant"] for entry in models["matrix"] if entry["round"] == 2])
        self.assertEqual([10, 4], [plan["planned_attempts"] for plan in (workflows, models)])

        # When previewing again, then the combined fingerprint and selected blocks are stable.
        self.assertEqual(summary["plan_sha256"], self.preview(definition=definition)["plan_sha256"])
        self.assertEqual(workflows, self.preview("--block", "workflows", definition=definition))
        self.assertEqual(models, self.preview("--block", "models", definition=definition))
        self.assertEqual(original, definition.read_bytes())

    def test_invalid_rounds_produce_no_plan(self):
        # When the count is outside the runner's bounds, then preview rejects the definition.
        for rounds in (0, 1001):
            with self.subTest(rounds=rounds):
                result = self.command(definition=self.definition_with_rounds(rounds))
                self.assertNotEqual(0, result.returncode)
                self.assertIn("1..1000", result.stderr)
                self.assertEqual("", result.stdout)
