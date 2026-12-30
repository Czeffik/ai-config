"""Exercise standalone sessions, exact plan approval and per-child accounting."""

import json
from pathlib import Path
import tempfile
import time
import unittest

from domain.trials import digest
from infrastructure.comparison_project import capture, prepare
from infrastructure.experiment_codex import run_codex
from infrastructure.experiment_plan import preview, variant_inputs
from infrastructure.artifacts import SUITE
from interfaces.experiment import terminal_text


class StandaloneTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.binding = prepare(self.root, linked=False)
        config = json.loads((SUITE / "experiments/java-wallet.json").read_text())
        plan = preview(dict(config, variants=config["variants"][2:3], rounds=1))
        self.variant = plan["variants"]["skills"]
        variant_inputs(self.root / "guidance", self.variant, plan["shared"])

    def invoke(self, approved, **changes):
        def decision(plan, deadline):
            return {"handoff_sha256": digest(plan), "independent_review": "pass", "approved": approved, **changes}
        return run_codex(self.root, self.binding, self.variant, None, time.monotonic() + 40, 20,
                         decision, fixture="reference" if approved else "denied")

    def test_exact_approved_plan_reaches_a_fresh_implementation_session(self):
        # Given separate planning and implementation clients with one child each.
        # When the operator approves this exact planning handoff.
        result = self.invoke(True)
        plan = (self.root / "planning/answer.txt").read_text().strip()
        decision = json.loads((self.root / "approval.json").read_text())
        # Then all four threads count exactly once and only implementation changes the starter.
        self.assertEqual(digest(plan), decision["handoff_sha256"])
        self.assertIn(plan, (self.root / "implementation/prompt.txt").read_text())
        self.assertEqual(4, len({r["session"] for r in result["sessions"]}))
        self.assertEqual(400, sum(r["input"] for r in result["sessions"]))
        self.assertTrue(result["usage_complete"])
        observed = {**self.variant["requested"], "service_tier": "standard"}
        self.assertTrue(all(r["observed"] == observed for r in result["sessions"]))
        self.assertEqual("delivered", capture(result["binding"], self.root / "snapshot")["state"])

    def test_no_implementation_without_a_plan_decision(self):
        # Given the same standalone skill and a withheld decision.
        # When the participant returns a plan.
        result = self.invoke(False)
        # Then the second client is never launched.
        self.assertEqual("approval-withheld", result["workflow"]["stop"])
        self.assertFalse((self.root / "implementation").exists())
        self.assertEqual("unchanged", capture(result["binding"], self.root / "snapshot")["state"])

    def test_terminal_display_escapes_control_sequences_and_direction_overrides(self):
        # Given a handoff containing terminal commands, when rendering, then show them literally.
        self.assertEqual("A\n\\x1b[2J\\u202eB", terminal_text("A\n\x1b[2J\u202eB"))

    def test_unverified_review_stops_before_implementation(self):
        # Given approval without a passing independent review, when planning finishes, then stop.
        self.assertEqual("approval-withheld", self.invoke(True, independent_review="unverified")["workflow"]["stop"])
        self.assertFalse((self.root / "implementation").exists())

    def test_review_for_a_different_plan_stops_before_implementation(self):
        # Given an approval bound to an earlier handoff, when the plan changes, then withhold execution.
        self.assertEqual("approval-withheld", self.invoke(True, handoff_sha256="earlier")["workflow"]["stop"])
        self.assertFalse((self.root / "implementation").exists())
