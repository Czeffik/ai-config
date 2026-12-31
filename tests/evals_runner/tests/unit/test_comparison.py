"""Independent Wallet grades and all-attempt accounting."""

import unittest

from domain.comparison import RELEASE_CRITERIA, product_grade, release_grade, totals
from domain.java_checks import RULES, SCENARIOS


class ComparisonDecisions(unittest.TestCase):
    def test_missing_rule_or_regression_evidence_cannot_pass_even_with_green_suites(self):
        # Given successful commands but an incomplete ArchUnit receipt.
        checks = {"public": {"status": "pass"}, "hidden": {"status": "pass", "scenarios": dict.fromkeys(SCENARIOS, "pass")},
                  "architecture": {"status": "pass"}, "submitted": {"status": "reported"}}
        # When the grader checks product evidence, then missing details remain unverified.
        self.assertEqual("unverified", product_grade(checks, {"status": "pass"})["status"])
        checks["architecture"]["rules"] = dict.fromkeys(RULES, "pass")
        self.assertEqual("unverified", product_grade(checks, {"status": "unverified"})["status"])
        self.assertEqual("fail", product_grade(checks, {"status": "fail"})["status"])
        self.assertEqual("pass", product_grade(checks, {"status": "pass"})["status"])
        del checks["hidden"]["scenarios"]["impossible_refund"]
        partial = product_grade(checks, {"status": "pass"})
        self.assertEqual("unverified", partial["behavior"])
        self.assertTrue(partial["incomplete"])

    def test_reference_mutation_success_cannot_override_a_broken_candidate_suite(self):
        # Given successful product probes and submitted tests that catch the reference regression.
        checks = {"public": {"status": "pass"}, "hidden": {"status": "pass", "scenarios": dict.fromkeys(SCENARIOS, "pass")},
                  "architecture": {"status": "pass", "rules": dict.fromkeys(RULES, "pass")}}
        # When the candidate suite fails or cannot be run, then its independent coverage stays visible.
        for receipt, expected in (("fail", "fail"), ("error", "unverified"), ("unverified", "unverified")):
            result = product_grade({**checks, "submitted": {"status": receipt}}, {"status": "pass"})
            self.assertEqual(expected, result["status"])
            self.assertEqual("pass", result["regression"]["status"])

    def test_only_complete_independently_confirmed_deliveries_are_accepted(self):
        # Given a committed product with a handoff and every independent criterion met.
        capture = {"state": "delivered", "clean": True, "commits": 1}
        workflow = {"stop": "completed", "handoff_present": True, "internal_ready": False}
        review = dict.fromkeys(RELEASE_CRITERIA, "pass")

        def release(**changes):
            return release_grade(capture, {"status": "pass"}, {**workflow, **changes}, review)["status"]

        # When release evidence changes, then internal readiness never substitutes for a gate.
        self.assertEqual("pass", release())
        self.assertEqual("fail", release(handoff_present=False))
        self.assertEqual("fail", release(stop="timeout"))
        review.pop("decomposition")
        self.assertEqual("unverified", release(internal_ready=True))
        capture["clean"] = False
        self.assertEqual("fail", release(internal_ready=True))

    def test_cost_includes_stops_and_retries_and_never_uses_an_incomplete_total(self):
        # Given a stopped attempt and an accepted retry.
        failed = {"workflow": {"stop": "timeout"}, "release": {"status": "fail"},
                  "usage": {"price_basis": "fixed", "tokens": 7, "cost_usd": "0.12"}}
        retry = {"workflow": {"stop": "completed"}, "release": {"status": "pass"}, "retry_of": 1,
                 "usage": {"price_basis": "fixed", "tokens": 8, "cost_usd": "0.17"}}
        # When aggregating, then both costs count and no acceptance has no unit price.
        self.assertIsNone(totals([failed])["cost_per_accepted_usd"])
        self.assertEqual("0.29", totals([failed, retry])["cost_per_accepted_usd"])
        for change in ({"tokens": None}, {"cost_usd": None}, {"price_basis": "different"}):
            partial = {**failed, "usage": {**failed["usage"], **change}}
            self.assertIsNone(totals([partial, retry])["cost_per_accepted_usd"])
            self.assertIsNone(totals([partial, retry])["cost_usd"])
