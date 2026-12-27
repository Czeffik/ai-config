"""Accounting and comparison examples independent of runner implementations."""
import unittest
from decimal import Decimal

from domain.shuttle_pairs import account, compare, requested

TERRA = {"model": "gpt-6.1-terra", "effort": "low"}
TEAM = {"planner": {"model": "gpt-6.2-sol", "effort": "high"}, "other_model_roles": TERRA}


def session(role="implementer", **changes):
    return dict({"id": role, "attempt": role, "role": role, "observed": TERRA, "seconds": 20,
                 "responses": [{"id": role, "input": 1000, "cached": 400, "output": 60,
                                "reasoning": 30, "cache_write": 0}],
                 "complete": True, "charge_usd": "0.12"}, **changes)


class PairedAccounting(unittest.TestCase):
    def test_planner_is_separate_and_supervision_changes_only_after_handoff(self):
        # given
        before, after = [requested(TEAM, arm) for arm in ("before", "after")]
        # when
        roles = requested(TEAM, "after")
        # then
        self.assertEqual(set(before) - set(after), {"execution-coordinator"})
        self.assertEqual(roles["planner"], TEAM["planner"])
        for role in ("coordinator", "plan-review", "implementer", "fixer", "card-review",
                     "final-review", "conflict"):
            self.assertEqual(roles[role], TERRA)

    def test_linked_session_counts_once_and_nested_tokens_are_subsets(self):
        # given
        worker = session()
        planner = session("planner", observed=TEAM["planner"])
        # when
        result = account(requested(TEAM, "after"), [worker, planner, worker], True)
        # then
        self.assertEqual(result["team"]["sessions"], 2)
        self.assertEqual(result["team"]["estimated_usd"], Decimal("0.00276"))
        self.assertEqual(result["team"]["charge_usd"], Decimal("0.24"))
        self.assertEqual(result["execution"]["estimated_usd"], Decimal("0.00092"))
        self.assertEqual(result["team"]["input"], 2000)
        self.assertEqual(result["team"]["output"], 120)
        self.assertEqual(result["team"]["reasoning"], 60)
        self.assertEqual(result["team"]["agent_seconds"], 40)

    def test_missing_and_disputed_evidence_leave_only_verified_subtotals(self):
        # given
        worker = session()
        # when
        result = account(requested(TEAM, "before"), [worker, session("fixer", complete=False)], False)
        # then
        self.assertIsNone(result["team"]["charge_usd"])
        self.assertIsNone(result["team"]["estimated_usd"])
        self.assertEqual(result["verified_partial"]["charge_usd"], Decimal("0.12"))

    def test_bad_assignments_duplicate_claims_and_invalid_counters_stop_collection(self):
        # given
        rows = [session("planner"), session("execution-coordinator"), session("fixer", id="implementer"),
                session("fixer", attempt="implementer"), session("fixer", responses=session()["responses"]),
                session("fixer", charge_usd="-1"), session("fixer", seconds=True)]
        for field in ("input", "output", "cached", "reasoning"):
            bad = session("fixer")
            bad["responses"][0][field] = -1
            rows.append(bad)
        # when / then
        for row in rows:
            with self.subTest(row=row), self.assertRaises(ValueError):
                account(requested(TEAM, "after"), [session(), row], True)

    def test_positive_baseline_ratio_of_sums_and_negative_savings(self):
        # given
        pairs = [(1, 2), (9, 3), (0, 1), (None, 2)]
        # when
        result = compare(pairs)
        # then
        self.assertEqual(result, {"matched": 2, "difference": 5, "percent": 50})
        self.assertEqual(compare(pairs[:1])["percent"], -100)
        self.assertIsNone(compare(pairs[2:])["difference"])


class ComparisonCoverage(unittest.TestCase):
    def test_incomplete_or_lower_quality_runs_cannot_establish_savings(self):
        # given
        from domain.shuttle_pairs import pair_results
        before = dict(team="P1", arm="before", eligible=True, active_seconds=100,
                      team_usage={"estimated_usd": Decimal("12")})
        after = dict(before, arm="after", active_seconds=50, eligible=False)
        # when
        result = pair_results([before, after])
        # then
        self.assertEqual(result["aggregate"]["active_seconds"]["matched"], 0)
        self.assertIsNone(result["pairs"]["P1"]["estimated_usd"]["difference"])

    def test_long_context_prices_all_tokens_and_missing_reasoning_stays_unknown(self):
        # given
        row = session()
        row["responses"][0].update(input=300000, reasoning=None)
        # when
        result = account(requested(TEAM, "after"), [row], True)
        # then
        self.assertEqual(result["team"]["estimated_usd"], Decimal("0.59969"))
        self.assertIsNone(result["team"]["reasoning"])

    def test_partial_price_coverage_preserves_verified_charge_and_phase(self):
        # given
        roles = requested(TEAM, "after")
        rows = [session("coordinator", charge_usd=None), session(), session("fixer", charge_usd=None)]
        # when
        result = account(roles, rows, True)
        # then
        self.assertIsNone(result["team"]["charge_usd"])
        self.assertEqual(result["verified_partial"]["charge_usd"], Decimal("0.12"))
        self.assertEqual(result["planning"]["estimated_usd"], Decimal("0.00092"))
        self.assertEqual(result["execution"]["agent_seconds"], 40)

    def test_elapsed_time_uses_only_blocked_human_intervals(self):
        # given
        from domain.shuttle_pairs import summarize
        row = dict(arm="before", requested=requested(TEAM, "before"))
        ledger = dict(state="failed", closed=True, elapsed_seconds=30, waiting_seconds=10)
        # when
        result = summarize(row, ledger, [session(), session("fixer")], {})
        # then
        self.assertEqual(result["active_seconds"], 20)
        self.assertEqual(result["team_usage"]["agent_seconds"], 40)
        self.assertFalse(result["eligible"])
        with self.assertRaises(ValueError):
            summarize(row, dict(ledger, waiting_seconds=31), [], {})
