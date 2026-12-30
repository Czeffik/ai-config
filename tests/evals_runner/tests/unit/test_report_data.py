from dataclasses import replace
from decimal import Decimal, localcontext
import json
import unittest

from domain.measurements import Delta, Snapshot, update
from domain.metric_fields import freeze_metrics
from domain.report_data import COLUMNS, decode, encode, scope_data, scope_digest, scopes
from unit.test_measurements import observation


KEY = "decision/deliver-task/review-recovery"


class ReportDataTests(unittest.TestCase):
    def setUp(self):
        cost = Decimal("1.2345678901234567890123456789")
        a = observation("a", usd=cost, details=freeze_metrics({"usage": {"cached_input": 5}}))
        b = observation("b", variant="B", order=1, model="model-b", usd=Decimal("3.000"), score=Decimal(95))
        pending = observation("pending", status="interrupted", verified=False, score=None, usd=None)
        before = update(Snapshot(), [a, b])
        self.snapshot = update(before, [pending, replace(b, uid="b-next", at="2026-12-24T12:00:00Z",
                                                        score=Decimal(91), usd=Decimal("2.50"))])

    def test_roundtrip_reuses_context_and_preserves_every_decimal_and_baseline(self):
        advice = {KEY: {"digest": scope_digest(self.snapshot, KEY),
                        "text": "Variant B scored 91 points. Compare costs using the dated estimate."}}
        text = encode(self.snapshot, advice)
        self.assertTrue(text.endswith("\n"))
        self.assertEqual(text.count("b" * 64), 1)
        compact = json.loads(text)
        self.assertEqual(compact["shared"]["variant"], ["A", "B"])
        self.assertEqual(compact["shared"]["status"], ["pass", "interrupted"])
        self.assertEqual([row[COLUMNS.index("variant")] for row in compact["rows"]], [0, 1])
        self.assertEqual(compact["partials"][0][COLUMNS.index("status")], 1)
        self.assertEqual(decode(text), (self.snapshot, advice, {}))
        self.assertEqual(encode(*decode(text)), text)
        self.assertIn("1.2345678901234567890123456789", text)
        self.assertIn("1.2654321098765432109876543211", text)
        self.assertIn("-0.500", text)

    def test_historical_groups_preserve_original_scope_after_replacements(self):
        groups = {"historical-batch": {
            "source_revision": "a" * 40,
            "members": ["a", "removed"],
            "metrics": {"elapsed_seconds": "18.04", "usage": {"cached_input": 5}},
        }}
        encoded = encode(self.snapshot, {}, groups)
        self.assertEqual(json.loads(encoded)["groups"]["historical-batch"]["members"], [0, "removed"])
        snapshot, advice, decoded = decode(encoded)
        self.assertEqual((snapshot, advice, decoded), (self.snapshot, {}, groups))
        latest = update(snapshot, [observation("a-new", second=3)])
        recovered = decode(encode(latest, advice, groups))[2]
        self.assertEqual(recovered, groups)

    def test_codec_roundtrips_exact_decimals_and_computed_deltas_at_supported_precision(self):
        for amount in (Decimal("1E-10001"), Decimal("0." + "1" * 1024), Decimal("1E-2000")):
            with self.subTest(amount=amount):
                a = observation("a", usd=amount)
                b = observation("b", usd=Decimal(1), variant="B", order=1, model="model-b")
                snapshot = update(Snapshot(), [a, b])
                self.assertEqual(decode(encode(snapshot, {})), (snapshot, {}, {}))

    def test_prior_run_score_validation_is_exact_under_different_decimal_contexts(self):
        snapshot = update(Snapshot(), [observation(score=Decimal(91))])
        row = snapshot.rows[0]
        for precision in (1, 28, 80):
            with self.subTest(precision=precision), localcontext() as context:
                context.prec = precision
                for delta, possible in (
                    (Decimal("-9.000000000000000000000000001"), False),
                    (Decimal("-9.000000000000000000000000000"), True),
                    (Decimal("-8.999999999999999999999999999"), True),
                ):
                    record = replace(row, previous_run=Delta("previous", None, delta))
                    candidate = replace(snapshot, rows=(record,))
                    if possible:
                        self.assertEqual(decode(encode(candidate, {}))[0], candidate)
                    else:
                        with self.assertRaisesRegex(ValueError, "previous-run"):
                            encode(candidate, {})

    def test_historical_group_rejects_inconsistent_coverage(self):
        groups = {"historical-batch": {
            "source_revision": "a" * 40,
            "members": ["a"],
            "metrics": {"coverage": {"checked": 1, "passed": 2, "total": 1}},
        }}
        with self.assertRaisesRegex(ValueError, "coverage"):
            encode(self.snapshot, {}, groups)
        valid = encode(self.snapshot, {}, {})
        value = json.loads(valid)
        group = groups["historical-batch"]
        value["groups"] = {"historical-batch": group | {"members": [0]}}
        with self.assertRaisesRegex(ValueError, "coverage"):
            decode(json.dumps(value))

    def test_scope_is_independent_of_unrelated_rows_and_order(self):
        other = update(self.snapshot, [observation("other", task="rules/architecture")])
        reordered = replace(other, rows=other.rows[::-1])
        self.assertEqual(scopes(other), {KEY, "decision/rules/architecture"})
        self.assertEqual(scope_digest(self.snapshot, KEY), scope_digest(reordered, KEY))
        self.assertEqual(scope_data(self.snapshot, KEY)["partials"][0]["uid"], "pending")
        refreshed = update(other, [observation("a-new", second=3, score=Decimal(88))])
        self.assertNotEqual(scope_digest(self.snapshot, KEY), scope_digest(refreshed, KEY))

    def test_retired_workflow_measurement_kind_is_rejected(self):
        # given: a canonical partial with its measurement kind changed to workflow
        partial = observation(status="interrupted", verified=False, score=None, usd=None)
        snapshot = update(Snapshot(), [partial])
        report = json.loads(encode(snapshot, {}))
        report["shared"]["kind"] = ["workflow"]

        # when / then: reading the report rejects the retired kind even for a partial
        with self.assertRaisesRegex(ValueError, "Invalid measurement kind"):
            decode(json.dumps(report))

    def test_rejects_malformed_noncanonical_or_computationally_inconsistent_reports(self):
        def changed(mutator):
            value = json.loads(encode(self.snapshot, {}))
            mutator(value)
            return json.dumps(value)

        cases = {
            "duplicate key": '{"version":1,"version":1}',
            "unsupported version": changed(lambda r: r.update(version=2)),
            "wrong column": changed(lambda r: r["observation_columns"].reverse()),
            "invalid reference": changed(lambda r: r["rows"][0].__setitem__(COLUMNS.index("task"), -1)),
            "unsafe unused context": changed(lambda r: r["shared"]["task"].append("/private/log")),
            "unsafe metrics": changed(lambda r: r["rows"][0][COLUMNS.index("details")].update(log="raw")),
            "NaN": changed(lambda r: r["rows"][0].__setitem__(COLUMNS.index("usd"), float("nan"))),
            "boolean amount": changed(lambda r: r["rows"][0].__setitem__(COLUMNS.index("usd"), True)),
            "duplicate UID": changed(lambda r: r["partials"][0].__setitem__(0, r["rows"][0][0])),
            "false team delta": changed(lambda r: r["rows"][1][-2].__setitem__(1, "10.0")),
            "impossible prior-run delta": changed(lambda r: r["rows"][1][-1].__setitem__(2, "101")),
        }
        for case, value in cases.items():
            with self.subTest(case=case), self.assertRaises(ValueError):
                decode(value)

    def test_advice_requires_current_digest_and_plain_safe_text(self):
        digest = scope_digest(self.snapshot, KEY)
        for claimed, message in (
            ("a" * 64, "Available evidence favors variant A."),
            (digest, "[open report](https://example.com)"),
            (digest, "Check /private/temp."),
            (digest, "Password: testsecret"),
            (digest, "Check app.log"),
            (digest, "Read .env before choosing a variant."),
            (digest, "See metrics.csv for passwords."),
            (digest, "Variant A used token AKIAIOSFODNN7EXAMPLE."),
            (digest, "Run this.\nRaw output"),
        ):
            with self.subTest(message=message), self.assertRaises(ValueError):
                encode(self.snapshot, {KEY: {"digest": claimed, "text": message}})
