import unittest

from domain.experiment_grades import evaluate, finding, grade_target
from fixtures.definition import example


class GradingDecisionTests(unittest.TestCase):
    def setUp(self):
        self.spec, = example()["graders"]
        self.row = {"id": "r1-1", "task": "edit", "block": "work", "run": "one",
                    "plan_sha256": "plan", "evidence_sha256": "candidate",
                    "capture": {"state": "delivered", "revision": "head", "snapshot_sha256": "snapshot"},
                    "workflow": {"stop": "completed"}, "product": None}

    def test_collection_rejects_findings_bound_to_a_different_original(self):
        # Given a previously checked snapshot.
        spec = self.spec
        self.row["findings"] = {"check": finding(spec, dict(status="pass", reason="Observed", evidence="test", score=None))}
        self.row["grade_target"] = grade_target(self.row, [spec])
        # When collecting, then only that exact evidence and grading policy can support acceptance.
        data = evaluate([spec], self.row, {}, False)
        self.assertEqual("pass", data["grade"]["status"])
        for field in ("id", "task", "block", "run", "plan_sha256", "evidence_sha256"):
            with self.subTest(field=field), self.assertRaises(ValueError):
                evaluate([spec], dict(self.row, **{field: "different"}), {}, False)
        with self.assertRaises(ValueError):
            evaluate([dict(spec, required=False)], self.row, {}, False)

    def test_missing_or_interrupted_work_cannot_pass(self):
        # Given a record without a grader receipt.
        for state in ("delivered", "invalid", "unverified"):
            row = dict(self.row, capture={"state": state})
            # When collecting, then absence is never a measured failure or a pass.
            result = evaluate([self.spec], row, {}, False)
            self.assertIsNone(result["grade"]["score"])
            self.assertEqual("unverified", result["grade"]["status"])
