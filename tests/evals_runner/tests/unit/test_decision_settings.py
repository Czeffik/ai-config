"""Check decision setting precedence and saved grid boundaries with supplied data."""

import unittest

from domain.matrix_checkpoint import settings, validate_selection
from domain.model_settings import model_tier, standard_settings


class DecisionSettings(unittest.TestCase):
    def test_only_a_unique_nonstandard_model_identifies_a_tier(self):
        # Given two tiers that share a model and a distinct standard model.
        tiers = {"frontier": "shared", "advanced": "shared", "standard": "baseline", "lightweight": "small"}
        config = {"providers": {"openai": tiers}}
        # When a model is supplied alone, then ambiguous or unknown settings stay unranked.
        for model, tier in (("shared", "custom"), ("unknown", "custom"), ("small", "lightweight")):
            with self.subTest(model=model):
                self.assertEqual(tier, model_tier(config, model, "baseline"))
        # When the configured standard model also occurs elsewhere, then it remains the baseline.
        tiers["frontier"] = "baseline"
        self.assertEqual("standard", model_tier(config, "baseline", "baseline"))

    def test_standard_effort_yields_to_an_explicit_effort_or_model(self):
        # Given distinct portable and client settings for the configured model.
        config = {"providers": {"openai": {"standard": {"model": "fixture", "effort": "medium"}}},
                  "efforts": {"openai": {"codex": {"low": "short", "medium": "normal", "high": "deep"}}}}
        for model, explicit, portable, mapped in (
                (None, None, "medium", "normal"),
                (None, "high", "high", "deep"),
                ("other", None, "low", "short"),
                ("other", "high", "high", "deep"),
                (None, "default", "default", None)):
            with self.subTest(model=model, effort=explicit):
                # When resolving defaults, then the chosen portable and client values agree.
                selected = standard_settings(config, model=model, effort=explicit)
                self.assertEqual((portable, mapped), (selected.portable_effort, selected.effort))


class MatrixSelection(unittest.TestCase):
    def setUp(self):
        self.selection = {"provider": "openai", "mode": "custom",
                          "models": {"advanced": "fixture-model", "standard": "fixture-model"},
                          "efforts": ["high", "low"], "effort_map": {"low": "short", "high": "deep"}}

    def test_saved_grid_preserves_tier_and_effort_axis_order(self):
        # Given explicit axis order and a shared model, when expanding cells.
        validate_selection(self.selection, require_complete=False)
        cells = list(settings(self.selection))

        # Then both tier labels are retained and client efforts follow portable order.
        self.assertEqual([(("advanced", "fixture-model"), "deep"), (("advanced", "fixture-model"), "short"),
                          (("standard", "fixture-model"), "deep"), (("standard", "fixture-model"), "short")], cells)

    def test_saved_effort_aliases_must_resolve_to_distinct_client_settings(self):
        # Given two aliases for one client setting, when validating the selected grid.
        selected = self.selection | {"effort_map": {"low": "short", "high": "short"}}

        # Then the two labels cannot be treated as distinct measurements.
        with self.assertRaisesRegex(ValueError, "distinct Codex efforts"):
            validate_selection(selected, require_complete=False)

    def test_complete_grid_requires_one_receipt_per_cell(self):
        # Given a two-by-two grid, when validating receipt counts at its boundaries.
        for count in (3, 5):
            with self.subTest(count=count), self.assertRaisesRegex(ValueError, "Incomplete decision matrix"):
                validate_selection(self.selection | {"batch_sha256": ["receipt"] * count}, require_complete=True)

        # Then exactly four receipts satisfy completeness, and preview allows unfinished grids.
        validate_selection(self.selection | {"batch_sha256": ["receipt"] * 4}, require_complete=True)
        validate_selection(self.selection, require_complete=False)
