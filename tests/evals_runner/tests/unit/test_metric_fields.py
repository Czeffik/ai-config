from copy import deepcopy
from decimal import Decimal, localcontext
import unittest

from domain.metric_fields import freeze_metrics, thaw_metrics


class MetricFieldsTests(unittest.TestCase):
    def test_preserves_historical_usage_and_grades_at_their_measured_scope(self):
        # Given published delivery metrics, a dated tariff and ordered grading evidence.
        metrics = {
            "date": "2026-12-13",
            "delivered_revision": "a" * 40,
            "result_hash": "b" * 64,
            "assessment_hash": "c" * 64,
            "candidate_id": "d" * 32,
            "scope": "implementation",
            "commits": 2,
            "price_basis": "openai-standard-2026-11-29",
            "price_kind": "estimated",
            "price_date": "2026-11-29",
            "seconds": Decimal("761.79"),
            "usd": Decimal("2.24873822"),
            "tokens": 5_335_906,
            "agents": [
                {"role": "coordinator", "requested_model": "gpt-6.3-astra",
                 "observed_model": "gpt-6.3-astra", "requested_effort": "default",
                 "observed_effort": "medium", "usd": "1.93395680",
                 "usage": {"uncached_input": 50903, "cached_input": 3020032, "output": 7968}},
                {"role": "implementer", "requested_model": "gpt-6-luna", "observed_model": None,
                 "usage": None},
            ],
            "checks": [
                {"id": "public", "passed": 2, "total": 2, "status": "pass"},
                {"id": "submitted", "passed": 1, "total": 1, "status": "reported"},
                {"id": "handoff", "status": "fail", "critical": True},
                {"id": "workflow", "status": "pass", "scope": "process"},
            ],
        }
        original = deepcopy(metrics)
        # When normalizing the supplied metrics.
        frozen = freeze_metrics(metrics)
        result = thaw_metrics(frozen)
        # Then all known measurements and explicit gaps survive with precise quantities.
        self.assertEqual({**metrics, "seconds": "761.79", "usd": "2.24873822"}, result)
        self.assertEqual(original, metrics)
        self.assertEqual(frozen, freeze_metrics(result))
        self.assertNotIn("usd", result["agents"][1])
        self.assertNotIn("seconds", result["agents"][0])

    def test_keeps_elapsed_time_segment_usage_and_data_gaps_distinct(self):
        # Given a delivery with a known linked segment and incomplete coverage.
        metrics = {
            "task": "implement-change/java",
            "elapsed_seconds": "11.28",
            "participant_seconds": "3.01",
            "attempts": 1,
            "expected_segments": 2,
            "observed_segments": 1,
            "priced_segments": 0,
            "coverage": {"checked": 2, "passed": 1, "total": 4},
            "agents": [{"agent_id": "c" * 64, "expected_segments": 1, "observed_segments": 1,
                        "finalized_segments": 0, "priced_segments": 0}],
            "segments": [{"id": "a" * 64, "attempt_id": "b" * 64, "agent_id": "c" * 64,
                          "phase": "implementation", "participant_seconds": "3.01",
                          "usage": {"input_tokens": 2, "output_tokens": 0}, "usd": None}],
        }
        # When normalizing the evidence.
        result = thaw_metrics(freeze_metrics(metrics))
        # Then elapsed and participant time, measured zeros and unknown cost remain distinct.
        self.assertEqual(metrics, result)
        self.assertNotIn("usd", result)
        self.assertNotIn("score", result)

    def test_freezes_records_canonically_and_preserves_inventory_order(self):
        # Given a decision attempt and retained source collections.
        checks = [{"id": "scope", "weight": 20}, {"id": "evidence", "weight": 80}]
        metrics = {"reads": 0, "loaded": False, "score": 20, "checks": checks}
        # When freezing twice with different field order and editing both mutable copies.
        frozen = freeze_metrics(metrics)
        reordered = freeze_metrics(dict(reversed(list(metrics.items()))))
        checks[0]["weight"] = 99
        thaw_metrics(frozen)["checks"].reverse()
        # Then mapping order has no effect, and inventory order and metrics survive mutation.
        self.assertEqual(frozen, reordered)
        self.assertEqual(
            {"reads": 0, "loaded": False, "score": "20",
             "checks": [{"id": "scope", "weight": 20}, {"id": "evidence", "weight": 80}]},
            thaw_metrics(frozen),
        )
        self.assertIsInstance(frozen, tuple)
        self.assertIsInstance(dict(frozen)["checks"], tuple)
        self.assertIsInstance(dict(frozen)["checks"][0], tuple)
        self.assertEqual((), freeze_metrics({}))
        self.assertEqual({}, thaw_metrics(()))

    def test_decimal_normalization_preserves_precision_across_contexts(self):
        # Given a tariff with a small nonzero rate.
        metrics = {"rates": [{"model": "gpt-6-luna",
                              "rates_usd_per_million": {"output": Decimal("1.23400E-10")}}]}
        # When normalizing under different decimal contexts.
        frozen = freeze_metrics(metrics)
        with localcontext() as context:
            context.prec = 2
            context.capitals = 0
            alternate = freeze_metrics(metrics)
        # Then the rate keeps its precision and its canonical representation.
        self.assertEqual(frozen, alternate)
        self.assertEqual("1.23400E-10",
                         thaw_metrics(frozen)["rates"][0]["rates_usd_per_million"]["output"])

    def test_rejects_private_fields_and_free_text_without_echoing_input(self):
        # Given raw evidence and private metadata at different depths.
        private = "private-files/answer.txt"
        examples = (
            {"prompt": private}, {"logs": [private]}, {"scope": "short private note"},
            {"provenance": "https://example.test/receipt"},
            {"agents": [{"session_id": private}]}, {"agents": [{"agent_id": private}]},
            {"agents": [{"role": "/root/worker"}]}, {"segments": [{"receipt_hash": private}]},
            {"checks": [{"answer": private}]}, {"checks": [{"id": "answer.txt"}]},
            {"coverage": {"source": private}}, {"usage": {private: 3}},
            {"rates": [{"rates_usd_per_million": {private: "0.5"}}]},
        )
        for metrics in examples:
            with self.subTest(metrics=metrics):
                # When normalizing each payload, then rejection reveals none of its contents.
                with self.assertRaises(ValueError) as error:
                    freeze_metrics(metrics)
                self.assertNotIn(private, str(error.exception))

    def test_rejects_malformed_numbers_dates_and_record_shapes(self):
        # Given wrong metric types, ranges and nested scopes.
        examples = (
            [], {"tokens": -1}, {"tokens": True}, {"tokens": "42"},
            {"usd": "NaN"}, {"usd": float("inf")}, {"usd": True}, {"usd": "1e" + "9" * 24},
            {"seconds": -1}, {"score": "100.01"}, {"price_kind": "invoice-text"},
            {"loaded": 1}, {"price_date": "2026-02-29"}, {"date": "20261213"},
            {"usage": 3}, {"agents": {"coordinator": {}}}, {"checks": [None]},
            {"checks": [{"critical": 1}]}, {"checks": [{"status": "unknown"}]},
            {"agents": [{"checks": []}]}, {"segments": [{"id": "private-segment"}]},
        )
        for metrics in examples:
            with self.subTest(metrics=metrics):
                # When normalizing each payload, then its malformed value is rejected.
                with self.assertRaises(ValueError):
                    freeze_metrics(metrics)

    def test_thaw_rejects_corrupted_frozen_data(self):
        # Given malformed or unapproved data in the frozen representation.
        examples = (
            {"tokens": 1}, (("tokens", 1), ("tokens", 2)), (("tokens",),),
            (("agents", [{"role": "coordinator"}]),), (("coverage", (("total", False),)),),
            (("agents", ((("role", "coordinator"), ("answer", "private")),)),),
        )
        for frozen in examples:
            with self.subTest(frozen=frozen):
                # When thawing each value, then it cannot bypass publication validation.
                with self.assertRaises(ValueError):
                    thaw_metrics(frozen)
