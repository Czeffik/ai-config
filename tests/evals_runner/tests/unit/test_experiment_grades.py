import unittest

from domain.experiment_grades import decide, finding, review_finding, review_template, wallet_finding
from domain.java_checks import SCENARIOS


def result(status="pass", score=None):
    return {"status": status, "score": score, "reason": "A fixture was checked.", "evidence": "Recorded fixture result."}


class ExperimentGradesTest(unittest.TestCase):
    def test_normalizes_once_and_enforces_the_required_raw_minimum(self):
        # Given scored graders with different raw scales and a required minimum.
        first = {"name": "first", "range": [1, 5], "weight": 3, "required": True, "minimumScore": 4}
        second = {"name": "second", "range": [0, 10], "weight": 1, "required": False}
        findings = {"first": finding(first, result(score=3)), "second": finding(second, result(score=10))}
        # When making the decision, then preserve the observed scores and enforce the raw threshold.
        outcome = decide([first, second], findings)
        self.assertEqual("fail", outcome["status"])
        self.assertEqual(0.625, outcome["score"])
        self.assertEqual(3, outcome["findings"]["first"]["score"])
        self.assertEqual(0.5, outcome["findings"]["first"]["normalized_score"])
        self.assertFalse(outcome["incomplete"])

    def test_required_failure_precedes_unknown_and_missing_weights_preclude_the_mean(self):
        # Given a failed check, a required review without an assessment and a missing weighted diagnostic.
        first = {"name": "first", "required": True}
        review = {"name": "review", "required": True}
        third = {"name": "third", "range": [0, 1], "weight": 2, "required": False}
        specs = [first, review, third]
        # When making the decision, then the missing review cannot undo an observed failure or supply a score.
        outcome = decide(specs, {"first": finding(first, result("fail"))})
        self.assertEqual("fail", outcome["status"])
        self.assertIsNone(outcome["score"])
        self.assertTrue(outcome["incomplete"])
        self.assertEqual("unverified", outcome["findings"]["review"]["status"])
        self.assertEqual("unverified", outcome["findings"]["third"]["status"])
        # And two passing checks with a missing optional weighted result leave acceptance and the total separate.
        passed = {spec["name"]: finding(spec, result()) for spec in (first, review)}
        self.assertEqual("unverified", decide(specs, {"first": passed["first"]})["status"])
        outcome = decide(specs, passed)
        self.assertEqual("pass", outcome["status"])
        self.assertIsNone(outcome["score"])
        self.assertTrue(outcome["incomplete"])
        # And a recorded zero is included in the weighted total.
        outcome = decide(specs, {**passed, "third": finding(third, result(score=0))})
        self.assertEqual(0, outcome["score"])
        self.assertFalse(outcome["incomplete"])

    def test_optional_unscored_diagnostic_does_not_change_acceptance_or_weight(self):
        # Given a required scored result and an optional diagnostic without a score.
        check = {"name": "check", "required": True, "range": [0, 1], "weight": 1}
        diagnostic = {"name": "diagnostic", "required": False}
        observed = {"check": finding(check, result(score=1))}
        # When the diagnostic is absent or reported, then the complete weighted result is still available.
        for findings in (observed, {**observed, "diagnostic": finding(diagnostic, result("reported"))}):
            outcome = decide([check, diagnostic], findings)
            self.assertEqual("pass", outcome["status"])
            self.assertEqual(1, outcome["score"])
            self.assertFalse(outcome["incomplete"])
        # And a task with diagnostics alone has no passing acceptance judgment.
        self.assertEqual("unverified", decide([diagnostic], {"diagnostic": finding(diagnostic, result("reported"))})["status"])

    def test_malformed_findings_cannot_influence_the_decision(self):
        # Given the configured scale and a strict four-field grader response contract.
        spec = {"name": "check", "required": True, "range": [0, 10]}
        invalid = [None, "pass", {"status": "pass"}, dict(result(), weight=20), result("success"),
                   dict(result(), reason=" "), dict(result(), evidence={}), dict(result(), evidence=" "),
                   *(result(score=score) for score in (-1, 11, float("nan"), float("inf"), 10 ** 400, True, "10")),
                   *(result(status, 5) for status in ("unverified", "incomplete", "error"))]
        # When accepting an invalid result or an unconfigured grader, then reject it.
        for response in invalid:
            with self.subTest(response=response), self.assertRaises(ValueError):
                finding(spec, response)
        with self.assertRaises(ValueError):
            finding({"name": "check", "required": True}, result(score=0))
        with self.assertRaises(ValueError):
            decide([spec], {"different": finding(spec, result(score=1))})
        # And preserve technical status independently of an observed failure.
        for status in ("unverified", "incomplete", "error", "reported"):
            with self.subTest(status=status):
                outcome = decide([spec], {"check": finding(spec, result(status))})
                self.assertEqual("unverified", outcome["status"])
                self.assertEqual(status, outcome["findings"]["check"]["status"])

    def test_missing_raw_minimum_is_unverified_and_extreme_weights_stay_finite(self):
        # Given valid finite scales and weights whose sum exceeds the float range.
        first = {"name": "first", "range": [-1e308, 1e308], "weight": 1e308, "required": True, "minimumScore": 0}
        second = {"name": "second", "range": [0, 1], "weight": 1e308, "required": False}
        # When scores are observed, then the normalized mean is finite and the required minimum passes.
        findings = {"first": finding(first, result(score=0)), "second": finding(second, result(score=1))}
        outcome = decide([first, second], findings)
        self.assertEqual(0.75, outcome["score"])
        self.assertEqual("pass", outcome["status"])
        # And a missing raw score cannot establish the minimum.
        findings["first"] = finding(first, result())
        outcome = decide([first, second], findings)
        self.assertIsNone(outcome["score"])
        self.assertEqual("unverified", outcome["status"])

    def test_wallet_preserves_hidden_points_and_separate_product_failure(self):
        # Given a product with all hidden observations and a separate failed criterion.
        spec = {"name": "wallet", "builtin": "wallet", "required": True, "range": [0, 9], "minimumScore": 9}
        hidden = {"status": "pass", "total": 9, "passed": 9, "scenarios": dict.fromkeys(SCENARIOS, "pass")}
        product = {"status": "fail", "checks": {"hidden": hidden}}
        # When grading Wallet, then keep nine points and the native product verdict without a composite.
        observed = wallet_finding(spec, product)
        self.assertEqual(9, observed["score"])
        self.assertEqual("fail", observed["status"])
        self.assertIsNone(decide([spec], {"wallet": observed})["score"])
        self.assertEqual(9, wallet_finding(spec, dict(product, status="unverified"))["score"])
        # And a missing observation does not become zero or erase the separate failed criterion.
        hidden["scenarios"].pop(SCENARIOS[0])
        incomplete = wallet_finding(spec, product)
        self.assertIsNone(incomplete["score"])
        self.assertEqual("fail", incomplete["status"])
        self.assertEqual("unverified", wallet_finding(spec, None)["status"])


class IndependentGradeTest(unittest.TestCase):
    def setUp(self):
        self.spec = {"name": "review", "builtin": "review", "required": True, "rubric": "Inspect the candidate."}
        self.row = {"run": "run", "id": "attempt", "plan_sha256": "plan", "evidence_sha256": "evidence",
                    "capture": {"state": "delivered", "snapshot_sha256": "snapshot", "revision": "head"}}

    def test_review_applies_only_to_the_bound_original_and_evidence(self):
        # Given a frozen candidate and a grader-specific review form.
        form = review_template(self.spec, self.row)
        self.assertEqual("unverified", review_finding(self.spec, self.row, None)["status"])
        self.assertEqual("unverified", review_finding(self.spec, self.row, form)["status"])
        form.update(reviewer="Independent fixture", independent=True, result=result())
        # When confirming the judgment, then retain it only for the exact target.
        observed = review_finding(self.spec, self.row, form)
        self.assertEqual("pass", observed["status"])
        self.assertEqual(form, observed["assessment"])
        for key in form["target"]:
            changed = dict(form, target={**form["target"], key: "another"})
            with self.subTest(key=key), self.assertRaises(ValueError):
                review_finding(self.spec, self.row, changed)
        with self.assertRaises(ValueError):
            review_finding(dict(self.spec, rubric="A changed rubric."), self.row, form)
        with self.assertRaises(ValueError):
            review_finding(self.spec, self.row, dict(form, independent=False))
        with self.assertRaises(ValueError):
            review_finding(self.spec, dict(self.row, capture={"state": "unverified"}), form)

    def test_model_review_preserves_model_prompt_version_and_settings(self):
        # Given the exact candidate and independent model-assessor identity.
        judge = {"model": "model", "prompt": "Inspect the frozen result", "version": "1", "settings": {"effort": "low"}}
        form = dict(review_template(self.spec, self.row), reviewer="Independent judge", independent=True,
                    result=result(), judge=judge)
        # When submitting the judgment, then require and retain its provenance.
        self.assertEqual(judge, review_finding(self.spec, self.row, form)["assessment"]["judge"])
        for key in judge:
            changed = {field: value for field, value in judge.items() if field != key}
            with self.subTest(key=key), self.assertRaises(ValueError):
                review_finding(self.spec, self.row, dict(form, judge=changed))
