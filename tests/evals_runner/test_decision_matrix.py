"""Exercise decision comparisons against the local, isolated participant fixture."""

from decimal import Decimal
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from decision_matrix import attempt_cost, candidates, summarize
from matrix_checkpoint import load, save
from test_evaluate import ATTEMPTS, CASES, Fixture


class MatrixFixture(Fixture):
    def invoke(self, *args):
        return subprocess.run([sys.executable, "-B", "tests/evals_runner/evaluate.py", "matrix", *args],
                              cwd=self.repo, env=self.env, text=True, capture_output=True, timeout=30)

    def prices(self, rates):
        path = self.bin / "prices.json"
        path.write_text(json.dumps({"openai": {"basis": "Fixture USD, 2026-10-01", "rates": rates}}))
        return str(path)

    @staticmethod
    def batch(run):
        return Path(next(line.split(": ", 1)[1] for line in run.stdout.splitlines() if line.startswith("Raw runs: ")))


class MatrixCLI(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.fixture = MatrixFixture(Path(directory.name).resolve())
        self.fixture.latest.write_text("Published comparison\n")

    def test_planning_covers_all_conditions_and_honors_tier_objects_and_explicit_efforts(self):
        # Given a configured tier that normally selects high effort.
        path = self.fixture.repo / "config/models.json"
        settings = json.loads(path.read_text())
        settings["providers"]["openai"]["frontier"] = {"model": "fixture-frontier", "effort": "high"}
        path.write_text(json.dumps(settings))
        # When planning all trials and a subset with repeated filters.
        all_cases = self.fixture.invoke("--plan")
        subset = self.fixture.invoke("--plan", "--suite", "rules", "--tier", "frontier", "--tier", "frontier",
                                     "--effort", "low", "--effort", "medium")
        # Then all four tiers and three efforts are counted, explicit choices override configured effort.
        self.assertEqual(0, all_cases.returncode, all_cases.stderr)
        self.assertIn(f"{ATTEMPTS * 12} attempts", all_cases.stdout)
        self.assertIn("frontier · fixture-frontier · low, medium, high · unpriced", all_cases.stdout)
        self.assertEqual(0, subset.returncode, subset.stderr)
        self.assertIn(f"{4 * sum(p.parent.name == 'rules' for p in CASES)} attempts", subset.stdout)
        self.assertIn("frontier · fixture-frontier · low, medium · unpriced", subset.stdout)
        self.assertNotIn("standard ·", subset.stdout)
        self.assertFalse((self.fixture.bin / "version-check").exists())
        self.assertEqual([], self.fixture.calls())

    def test_invalid_options_and_invalid_prices_do_not_spend_usage(self):
        # Given an incomplete tariff for the standard tier.
        settings = json.loads((self.fixture.repo / "config/models.json").read_text())
        standard = settings["providers"]["openai"]["standard"]
        model = standard["model"] if isinstance(standard, dict) else standard
        price = self.fixture.prices({model: {"output": 1}})
        # When the opt-in, suite, effort or price card is invalid.
        for args in ((), ("--tier", "lightweight"), ("--live", "--suite", "missing"),
                     ("--live", "--case", "architecture"), ("--live", "--suite", "rules", "--case", "missing"),
                     ("--live", "--effort", "excessive"), ("--live", "--rates-file", price)):
            with self.subTest(args=args):
                # Then validation stops before the first participant or version check.
                self.assertNotEqual(0, self.fixture.invoke(*args).returncode)
        self.assertFalse((self.fixture.bin / "version-check").exists())
        self.assertEqual([], self.fixture.calls())

    def test_single_rule_case_has_only_two_controls_per_setting_and_replays_offline(self):
        # Given one selected scenario and two reasoning levels.
        options = ("--suite", "rules", "--case", "architecture", "--tier", "standard",
                   "--effort", "low", "--effort", "high")
        # When previewing then running against the private participant stub.
        self.assertIn("4 attempts", self.fixture.invoke("--plan", *options).stdout)
        run = self.fixture.invoke("--live", *options)
        self.assertEqual(0, run.returncode, run.stderr)
        # Then all four prompts are identical and replay keeps the selected case.
        calls = self.fixture.calls()
        self.assertEqual(4, len(calls))
        self.assertEqual(1, len({c["prompt"] for c in calls}))
        (self.fixture.bin / "codex").unlink()
        report = self.fixture.invoke("--collect", self.fixture.batch(run))
        self.assertEqual(0, report.returncode, report.stderr)
        self.assertIn("Single case · rules / architecture", report.stdout)
        self.assertNotIn("review-scope", report.stdout)

    def test_mapped_grid_is_validated_before_the_client_and_replayed_from_saved_efforts(self):
        # Given a mapping with a renamed client effort and an unsupported portable effort.
        path = self.fixture.repo / "config/models.json"
        config = json.loads(path.read_text())
        config["efforts"]["openai"]["codex"] = {"low": "fixture-low"}
        path.write_text(json.dumps(config))
        options = ("--suite", "rules", "--case", "architecture", "--tier", "standard")
        unsupported = self.fixture.invoke("--live", *options, "--effort", "high")
        self.assertIn("Unsupported effort 'high'", unsupported.stderr)
        self.assertFalse((self.fixture.bin / "version-check").exists())
        self.assertEqual([], self.fixture.calls())

        # When running one supported cell, then the child gets the mapped value.
        run = self.fixture.invoke("--live", *options, "--effort", "low")
        self.assertEqual(0, run.returncode, run.stderr)
        self.assertIn("low (fixture-low)", run.stdout)
        calls = self.fixture.calls()
        self.assertEqual(2, len(calls))
        self.assertTrue(all('model_reasoning_effort="fixture-low"' in call["args"] for call in calls))
        root = self.fixture.batch(run)
        manifest = json.loads((root / "matrix.json").read_text())
        self.assertEqual({"low": "fixture-low"}, manifest["effort_map"])
        # And replay uses recorded settings after the current mapping changes.
        config["efforts"]["openai"]["codex"] = {}
        path.write_text(json.dumps(config))
        (self.fixture.bin / "codex").unlink()
        replay = self.fixture.invoke("--collect", root)
        self.assertEqual(0, replay.returncode, replay.stderr)
        self.assertEqual((root / "summary.md").read_text(), replay.stdout)
        self.assertIn("| fixture-low | 0 | fail |", replay.stdout)

    def test_effort_aliases_are_allowed_individually_and_rejected_in_selected_or_saved_grids(self):
        # Given two portable levels mapped to one client setting.
        path = self.fixture.repo / "config/models.json"
        config = json.loads(path.read_text())
        config["efforts"]["openai"]["codex"] = {"medium": "shared", "high": "shared"}
        config["providers"]["openai"]["advanced"] = config["providers"]["openai"]["standard"]
        path.write_text(json.dumps(config))
        scope = ("--suite", "rules", "--case", "architecture", "--tier", "standard")
        duplicate = self.fixture.invoke("--live", *scope, "--effort", "medium", "--effort", "high")
        self.assertIn("distinct Codex efforts", duplicate.stderr)
        self.assertFalse((self.fixture.bin / "version-check").exists())
        self.assertEqual([], self.fixture.calls())

        # When selecting one effort, shared tiers can be measured and replayed.
        run = self.fixture.invoke("--live", *scope, "--tier", "advanced", "--effort", "high")
        self.assertEqual(0, run.returncode, run.stderr)
        root = self.fixture.batch(run)
        replay = self.fixture.invoke("--collect", root)
        self.assertEqual(0, replay.returncode, replay.stderr)
        self.assertIn("Groups with repeated model and effort settings", replay.stdout)
        self.assertIn("No qualifying comparison.", replay.stdout)
        self.assertEqual(4, len(self.fixture.calls()))
        # And a saved grid advertising duplicate effective settings fails before replay or resume.
        manifest = root / "matrix.json"
        data = load(manifest)
        data["efforts"] = ["medium", "high"]
        data["effort_map"] = {"medium": "shared", "high": "shared"}
        data["batch_sha256"] *= 2
        save(manifest, data)
        (self.fixture.bin / "version-check").unlink()
        for options in (("--collect", root), ("--plan", "--resume", root), ("--live", "--resume", root)):
            with self.subTest(options=options):
                rejected = self.fixture.invoke(*options)
                self.assertEqual(2, rejected.returncode, rejected.stderr)
                self.assertIn("distinct Codex efforts", rejected.stderr)
        self.assertFalse((self.fixture.bin / "version-check").exists())
        self.assertEqual(4, len(self.fixture.calls()))

    def test_complete_run_preserves_published_scores_and_reprices_verified_traces_offline(self):
        # Given a single-agent CLI reporting a known cache split but no supplied model prices.
        stub = self.fixture.bin / "codex"
        stub.write_text(stub.read_text().replace('"input_tokens": 31', '"input_tokens": 31, "cached_input_tokens": 7'))
        prices = self.fixture.prices({})
        # When running every decision suite at one setting.
        run = self.fixture.invoke("--live", "--tier", "lightweight", "--effort", "medium", "--rates-file", prices)
        self.assertEqual(0, run.returncode, run.stderr)
        root = self.fixture.batch(run)
        summary = (root / "summary.md").read_text()
        # Then all conditions appear with the failed answers, no fabricated cost and no new trend.
        self.assertEqual(ATTEMPTS, len(self.fixture.calls()))
        self.assertIn("| rules | Rules |", summary)
        self.assertNotIn("| rules | Rules + skill |", summary)
        self.assertIn("| implement-change | Rules + skill |", summary)
        self.assertIn("| rules / review-scope | Rules |", summary)
        self.assertIn("| — | — |", summary)
        self.assertIn("No qualifying comparison.", summary)
        self.assertEqual("Published comparison\n", self.fixture.latest.read_text())
        # When the executable is gone and the original evidence is replayed with and without a price.
        stub.unlink()
        self.assertEqual(summary, self.fixture.invoke("--collect", root).stdout)
        model = json.loads((root / "matrix.json").read_text())["models"]["lightweight"]
        override = self.fixture.prices({model: {"uncached_input": 1, "cached_input": 0.5, "output": 2}})
        replay = self.fixture.invoke("--collect", root, "--rates-file", override)
        # Then cached tokens are priced once and zero passes leave the denominator undefined.
        self.assertEqual(0, replay.returncode, replay.stderr)
        n = sum(p.parent.name == "rules" for p in CASES)
        self.assertIn(f"| {38 * n} | {0.0000415 * n:.8f} | — |", replay.stdout)
        self.assertIn("Fixture USD, 2026-10-01", replay.stdout)
        self.assertEqual(summary, (root / "summary.md").read_text())
        self.assertEqual("Published comparison\n", self.fixture.latest.read_text())
        # When a saved trace is altered.
        trace = root / "001/001/trace.jsonl"
        trace.write_text(trace.read_text() + "\n")
        # Then the replay cannot silently use the new usage.
        self.assertNotEqual(0, self.fixture.invoke("--collect", root).returncode)

    def test_collection_checks_the_complete_grid_and_detects_edited_timings(self):
        # Given two verified comparisons on the same rules cases.
        run = self.fixture.invoke("--live", "--suite", "rules", "--tier", "standard",
                                  "--effort", "low", "--effort", "high")
        self.assertEqual(0, run.returncode, run.stderr)
        root = self.fixture.batch(run)
        summary = (root / "summary.md").read_text()
        self.assertEqual(2, summary.count("| rules | Rules |"))
        self.assertEqual(summary, self.fixture.invoke("--collect", root).stdout)
        # When a saved elapsed time changes.
        path = root / "002/batch.json"
        data = json.loads(path.read_text())
        data["records"][0]["seconds"] += 1
        path.write_text(json.dumps(data))
        # Then the original report is preserved and the comparison is rejected.
        self.assertIn("Saved measurement changed", self.fixture.invoke("--collect", root).stderr)
        self.assertEqual(summary, (root / "summary.md").read_text())

    def test_fallback_stops_the_remaining_settings_and_cannot_be_collected(self):
        # Given a CLI that used a different model.
        (self.fixture.bin / "fallback").touch()
        # When measuring several efforts.
        run = self.fixture.invoke("--live", "--suite", "rules", "--tier", "standard")
        # Then the incomplete matrix stops at the first response and preserves history.
        self.assertNotEqual(0, run.returncode)
        self.assertEqual(1, len(self.fixture.calls()))
        root = self.fixture.batch(run)
        self.assertNotEqual(0, self.fixture.invoke("--collect", root).returncode)
        self.assertFalse((root / "summary.md").exists())
        self.assertEqual("Published comparison\n", self.fixture.latest.read_text())


class MatrixResults(unittest.TestCase):
    def test_billing_withholds_nonstandard_or_incomplete_usage(self):
        # Given a standard short-context price card.
        rates = {"uncached_input": 2, "cached_input": 0.1, "output": 10}
        usage = {"input_tokens": 90, "cached_input_tokens": 20, "output_tokens": 10}
        # When usage includes unsupported cache writes, missing counts, long input or invalid data.
        for changes in ({"cache_write_input_tokens": 1}, {"cached_input_tokens": None}, {"input_tokens": 100_001},
                        {"output_tokens": -1}, {"cached_input_tokens": 91}, {"output_tokens": True}):
            with self.subTest(changes=changes):
                event = {"type": "turn.completed", "usage": {**usage, **changes}}
                # Then no total is priced.
                self.assertIsNone(attempt_cost([event], rates))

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
