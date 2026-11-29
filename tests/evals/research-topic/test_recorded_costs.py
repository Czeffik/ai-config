"""Audit published costs from the saved counters, independently of the runner and renderer."""

import csv
import json
import unittest
from collections import defaultdict
from decimal import Decimal
from pathlib import Path


RESULTS = Path(__file__).resolve().parent / "results"
COUNTERS = ("uncached_input", "cached_input", "output")
# The original CSV predates embedded rate cards. These are its published November 2026 USD rates.
LEGACY_RATES = {
    "gpt-6.2-astra": ("8", "0.40", "40"), "gpt-6.2-sol": ("2", "0.10", "10"),
    "gpt-6-astra": ("10", "1", "50"), "gpt-6.1-terra": ("1", "0.05", "5"),
    "gpt-6-luna": ("0.10", "0.01", "0.50"),
}


def token_cost(role, prices):
    tokens = [int(role[key]) for key in COUNTERS]
    if any(count < 0 for count in tokens):
        raise ValueError("Negative billed token count")
    return sum(count * Decimal(str(price)) for count, price in zip(tokens, prices)) / 1_000_000


class RecordedCosts(unittest.TestCase):
    def test_snapshots_reconcile_to_their_original_rates_and_csv(self):
        for path in sorted(RESULTS.glob("*/details.json")):
            trials = json.loads(path.read_text())
            with path.with_name("summary.csv").open() as stream:
                csv_rows = list(csv.DictReader(stream))
            with self.subTest(snapshot=path.parent.name):
                self.assertEqual(len(csv_rows), len(trials))
            for index, (trial, exported) in enumerate(zip(trials, csv_rows), 1):
                with self.subTest(snapshot=path.parent.name, row=index):
                    summary = trial["summary"]
                    self.assertEqual(exported, {k: "" if v is None else str(v) for k, v in summary.items()})
                    accounting = trial["accounting"]
                    self.assertEqual(summary["cost_usd"], accounting["cost_usd"])
                    if trial["client_kind"] == "codex":
                        self.check_session_prices(trial)

    def check_session_prices(self, trial):
        accounting, summary = trial["accounting"], trial["summary"]
        amounts = []
        for role in accounting["roles"]:
            if role["usd"] is None:
                continue
            self.assertEqual(role["actual_provider"], summary["provider"])
            rates = accounting["rates_usd_per_million"][role["actual_model"]]
            amount = token_cost(role, [rates[key] for key in COUNTERS])
            self.assertEqual(amount, Decimal(role["usd"]), role["role"])
            amounts.append(amount)
        if accounting["accounting_error"]:
            self.assertIsNone(summary["cost_usd"])
        else:
            self.assertTrue(amounts)
            self.assertEqual(len(amounts), len(accounting["roles"]))
            self.assertEqual(sum(amounts), Decimal(summary["cost_usd"]))

    def test_earlier_csv_matches_published_routing_and_all_role_totals(self):
        totals = defaultdict(Decimal)
        with (RESULTS / "2026-11-29" / "usage.csv").open() as stream:
            for row in csv.DictReader(stream):
                with self.subTest(model=row["start_model"], role=row["role"], scenario=row["case"]):
                    actual = token_cost(row, LEGACY_RATES[row["actual_model"]])
                    self.assertEqual(actual, Decimal(row["usd"]))
                    totals[row["case"], row["start_model"]] += actual
        routing = sum(value for (scenario, _), value in totals.items() if scenario == "routing")
        self.assertEqual(Decimal("2.74754796"), routing)
        self.assertEqual(Decimal("0.787454"), totals["cost", "gpt-6-astra"])
        self.assertEqual(Decimal("0.00993624"), totals["cost", "gpt-6-luna"])
