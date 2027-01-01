import unittest

from domain.experiment_grades import evaluate, finding, grade_target, unresolved_observation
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

    def test_summary_requires_all_weighted_observations_without_inventing_a_release_gate(self):
        # Given a descriptive experiment whose sole grader contributes a score.
        spec = dict(self.spec, required=False, weight=1, range=[0, 1])
        row = dict(self.row, uncertain=False, grade_target=grade_target(self.row, [spec]))
        self.assertTrue(unresolved_observation(evaluate([spec], row, {}, False)))
        # When a declared score is present, then the observation is complete even without acceptance criteria.
        row["findings"] = {"check": finding(spec, dict(status="reported", reason="Observed", evidence="test", score=0))}
        measured = evaluate([spec], row, {}, False)
        self.assertEqual("unverified", measured["release"]["status"])
        self.assertFalse(unresolved_observation(measured))

    def test_confirmed_stop_does_not_hide_unresolved_grading_of_a_captured_delivery(self):
        # Given a timeout that left a frozen candidate.
        row = dict(self.row, uncertain=False, workflow={"stop": "timeout"})
        # When its required result is missing, then preserve the previous publication.
        self.assertTrue(unresolved_observation(evaluate([self.spec], row, {}, False)))
