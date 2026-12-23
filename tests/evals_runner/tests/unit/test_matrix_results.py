"""Check aggregation and candidate eligibility without external effects."""

from decimal import Decimal
import unittest

from domain.matrix_results import candidates, summarize


class MatrixResults(unittest.TestCase):
    def test_failed_attempts_contribute_to_cost_per_pass_and_missing_data_is_never_zero(self):
        # Given a passing and a failing response with distinct costs.
        passed = {"status": "pass", "score": 90, "usd": Decimal("0.3"), "seconds": 2, "tokens": 100,
                  "checks": [{"critical": True, "status": "pass"}], "loaded": True}
        failed = {"status": "fail", "score": 10, "usd": Decimal("0.1"), "seconds": 1, "tokens": 20,
                  "checks": [{"critical": True, "status": "fail"}], "loaded": None}
        # When aggregating the same condition across all cases.
        total = summarize([passed, failed])
        unpriced = summarize([passed, {**failed, "usd": None, "tokens": None}])
        # Then every attempt counts and unavailable data suppresses the affected totals.
        self.assertEqual({"score": 50, "passed": 1, "count": 2, "seconds": 3, "tokens": 120, "critical": 1, "reads": 1,
                          "usd": Decimal("0.4"), "per_pass": Decimal("0.4")}, total)
        for key in ("usd", "per_pass", "tokens"):
            self.assertIsNone(unpriced[key])

    def test_candidates_require_comparable_priced_settings_and_all_cases_passing(self):
        # Given a tie on acceptance and mean score, and a cheaper failed alternative.
        first = {"model": "same", "effort": "low", "score": 96, "passed": 3, "count": 3, "usd": 3}
        second = {**first, "effort": "medium", "usd": 2}
        failed = {**first, "model": "other", "usd": 1, "passed": 2, "score": 99}
        # When comparing all settings, a single option or a missing price.
        # Then the lower-cost tie wins only in the complete comparison.
        self.assertEqual([second], candidates([first, second, failed]))
        self.assertEqual([], candidates([first]))
        self.assertEqual([], candidates([first, {**second, "usd": None}]))

    def test_candidates_require_distinct_effective_settings_even_when_tier_names_differ(self):
        # Given two tiers using the same model and effort with different scores.
        first = {"tier": "standard", "model": "shared", "effort": "low",
                 "score": 82, "passed": 3, "count": 3, "usd": 3}
        alias = {**first, "tier": "advanced", "score": 96, "usd": 2}
        other = {**first, "tier": "frontier", "model": "other"}
        # When comparing those observations, the repeated effective setting cannot yield a recommendation.
        self.assertEqual([], candidates([first, alias]))
        self.assertEqual([], candidates([first, alias, other]))
