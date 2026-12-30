"""Verify what each scripted adapter receives before the independent grading step."""

import json
from pathlib import Path
import tempfile
import unittest

from domain.trials import digest
from infrastructure.wallet_comparison import IMAGE, preview, rehearse


class WalletInputs(unittest.TestCase):
    def test_every_adapter_receives_the_same_case_and_only_its_declared_support(self):
        # Given the same no-output script across all adapter configurations.
        root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        plan = preview(IMAGE)
        for name, variant in plan["variants"].items():
            with self.subTest(variant=name):
                attempt = root / name
                attempt.mkdir()
                script = {"variant": name, "scenario": "no-output", "committed": False, "label": "sample"}
                # When the adapter stops with the untouched starter, no grader is necessary.
                result = rehearse(attempt, plan, script, grader=None)
                # Then the actual files are bound to the same contract with no oracle or solution.
                public = json.loads((attempt / "case.json").read_text())
                self.assertNotIn("grader", public)
                self.assertEqual(plan["shared_sha256"], digest({**public, "grader": plan["shared"]["grader"]}))
                self.assertEqual(plan["shared"]["grader"]["expected_starter"], result["capture"]["snapshot_sha256"])
                self.assertIsNone(result["product"])
                for filename in ("HiddenChecks.java", "ArchitectureChecks.java", "SubmissionTests.java"):
                    self.assertFalse(list(attempt.rglob(filename)))
                support = attempt / "instructions"
                self.assertEqual(variant["rules"], (support / "rules/collaboration.md").is_file())
                skills = sorted(path.parent.name for path in support.glob("skills/*/SKILL.md"))
                self.assertEqual(variant["skills"], skills)
                self.assertEqual(variant["worktree"] == "linked", (attempt / "project/.git").is_file())
                if variant["rules"]:
                    models = json.loads((support / "config/models.json").read_text())
                    self.assertEqual({"comparison": public["requested"]["model"]}, models["providers"]["openai"])
                    for skill in skills:
                        for role in models["skills"][skill]["roles"].values():
                            self.assertEqual({"tier": "comparison", "effort": public["requested"]["effort"]}, role)
