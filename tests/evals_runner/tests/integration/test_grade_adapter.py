"""Read independent evidence without starting checks or a participant."""

import json
from pathlib import Path
import tempfile
import unittest

from domain.definition import resolve
from fixtures.definition import example
from infrastructure.grade_adapter import Graders, assessment, grader_implementation, templates


class GradeAdapterTest(unittest.TestCase):
    def test_only_the_frozen_review_target_can_supply_a_missing_judgment(self):
        # Given a reviewer selected for a captured task, with no executable checks.
        definition = example()
        definition["graders"] = [{"name": "review", "tasks": ["edit"], "builtin": "review",
                                  "rubric": "Verify this delivery.", "required": True}]
        config, = resolve(definition)
        directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        row = dict(id="r1-1", task="edit", block="work", run="run", plan_sha256="plan", evidence_sha256="packet",
                   capture=dict(state="delivered", revision="head", snapshot_sha256="source"),
                   workflow=dict(stop="completed"))
        shared = {"grader": {"implementation": grader_implementation(config)}}
        plan = {"config": config, "shared": shared}
        row.update(Graders(plan).check(directory, row))
        shared["grader"]["implementation"].clear()
        with self.assertRaisesRegex(ValueError, "implementation changed"):
            Graders(plan)
        (path, form), = templates(directory, row, config)
        path.write_text(json.dumps(form))
        self.assertEqual("unverified", assessment(directory, row, config)["grade"]["status"])
        # When entering an independent judgment, then collection uses it only for this candidate.
        form.update(reviewer="Reviewer", independent=True,
                    result={"status": "pass", "score": None, "reason": "Passed", "evidence": "Direct inspection"})
        path.write_text(json.dumps(form))
        self.assertEqual("pass", assessment(directory, row, config)["grade"]["status"])
        form["target"]["revision"] = "other"
        path.write_text(json.dumps(form))
        with self.assertRaises(ValueError):
            assessment(directory, row, config)
