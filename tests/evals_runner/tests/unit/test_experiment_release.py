import unittest

from domain.experiment_release import assess, review_template


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        self.row = {"run": "run", "id": "r1-1", "plan_sha256": "plan", "evidence_sha256": "handoff and history",
                    "capture": {"state": "delivered", "clean": True, "commits": 1,
                                "snapshot_sha256": "snapshot", "revision": "head"},
                    "product": {"status": "pass"},
                    "workflow": {"stop": "completed", "handoff_present": True, "internal_ready": True}}
        self.form = review_template(self.row)
        self.form.update(reviewer="independent fixture", independent=True)
        for item in self.form["criteria"].values():
            item.update(status="pass", evidence="Synthetic check of frozen fixture")

    def test_every_gate_and_candidate_binding_is_required(self):
        # Given a passing product and an internal ready signal without a review.
        self.assertEqual("unverified", assess(self.row, None, False)["status"])
        # When making an independent decision, then human policy remains a separate gate.
        self.assertEqual("pass", assess(self.row, self.form, False)["status"])
        self.assertEqual("unverified", assess(self.row, self.form, True)["status"])
        self.form["human"].update(name="human fixture", status="pass", evidence="Synthetic approval")
        self.assertEqual("pass", assess(self.row, self.form, True)["status"])
        # And no other version or handoff can reuse these approvals.
        for key in self.form["target"]:
            changed = dict(self.form, target={**self.form["target"], key: "another"})
            with self.subTest(key=key), self.assertRaises(ValueError):
                assess(self.row, changed, True)

    def test_missing_independent_decision_or_required_criterion_cannot_pass(self):
        # Given otherwise complete evidence, when the assessor is not independent, then reject.
        with self.assertRaises(ValueError):
            assess(self.row, dict(self.form, independent=False), False)
        # And each missing decision stays unverified even with complete checks.
        for name in self.form["criteria"]:
            reduced = dict(self.form["criteria"])
            del reduced[name]
            self.assertEqual("unverified", assess(self.row, dict(self.form, criteria=reduced), False)["status"])
        # And an independent pass cannot override a stopped attempt or a dirty tree.
        self.row["workflow"]["stop"] = "timeout"
        self.assertEqual("fail", assess(self.row, self.form, False)["status"])
        self.row["workflow"]["stop"] = "completed"
        self.row["capture"]["clean"] = False
        self.assertEqual("fail", assess(self.row, self.form, False)["status"])

    def test_model_assessment_requires_judge_metadata_and_an_independent_reviewer(self):
        # Given a model judgment on this frozen release.
        judge = dict(model="fixture", prompt="Inspect the commit.", version="v1", settings={})
        self.form["judge"] = judge
        # When collecting it, then preserve provenance and reject incomplete or unattributed evidence.
        self.assertEqual(judge, assess(self.row, self.form, False)["assessment"]["judge"])
        for change in (dict(judge=dict(judge, version="")), dict(reviewer=None), dict(independent=False)):
            with self.subTest(change=change), self.assertRaises(ValueError):
                assess(self.row, {**self.form, **change}, False)
