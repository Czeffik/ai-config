import unittest

from domain.delivery_report import verdict as decide_verdict
from domain.delivery_review import RUBRIC, process_criteria, rubric
from domain.java_checks import RULES, TOTALS


def verdict(result, review):
    return decide_verdict(result, review, process_criteria=process_criteria, rubric=rubric, architecture_rules=RULES)


class DeliveryVerdictTest(unittest.TestCase):
    def test_architecture_failure_or_missing_evidence_cannot_be_overridden_by_review(self):
        # Given a reviewed Java delivery with all business checks passing.
        checks = {name: {"status": "pass"} for name in TOTALS}
        checks["submitted"]["status"] = "reported"
        result = dict(project="java", exit_code=0, checks=checks, clean=True, omitted=0, commits=2,
                      inputs_intact=True, hashes={"answer.txt": "fixture"}, routing="pass")
        review = {k: {"status": "pass"} for k in RUBRIC}
        # When architecture evidence is absent or contains a violation, then it cannot pass.
        self.assertEqual("unverified", verdict(result, review))
        checks["architecture"]["rules"] = dict.fromkeys(RULES, "pass")
        self.assertEqual("pass", verdict(result, review))
        checks["architecture"]["rules"]["domain_io"] = "fail"
        self.assertEqual("fail", verdict(result, review))

    def test_confirmed_failures_and_missing_evidence_survive_positive_assessment(self):
        # Given positive judgments but one failed trusted probe.
        checks = {"hidden": {"status": "fail"}, "public": {"status": "pass"}, "submitted": {"status": "reported"}}
        result = dict(project="shuttle", exit_code=0, checks=checks, clean=True, omitted=0, commits=2, inputs_intact=True,
                      hashes={"answer.txt": "fixture"}, routing="pass")
        review = {k: {"status": "pass"} for k in RUBRIC}
        # Then the external assessment cannot override a failure, missing files or unknown setup.
        self.assertEqual("fail", verdict(result, review))
        checks["hidden"]["status"] = "pass"
        self.assertEqual("unverified", verdict({**result, "omitted": 1}, review))
        self.assertEqual("fail", verdict({**result, "clean": False}, review))
        checks["submitted"]["status"] = "unverified"
        self.assertEqual("unverified", verdict(result, review))
        checks["public"]["status"] = "error"
        self.assertEqual("error", verdict(result, review))
