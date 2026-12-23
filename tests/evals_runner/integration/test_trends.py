"""Verify that only complete matched runs enter the rolling Markdown report."""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from functools import partial
from infrastructure.trends import publish as store_publish
from interfaces.trends import render

publish = partial(store_publish, render=render)


class Evaluation:
    @staticmethod
    def attempt(suite, case, condition, score):
        checks = [{"name": "Correct unit", "weight": 20, "critical": True, "status": "pass" if score == 100 else "fail"},
                  {"name": "Correct count", "weight": 80, "critical": False, "status": "pass" if score else "fail"}]
        return {"suite": suite, "case": case, "condition": condition, "score": score, "checks": checks,
                "status": "pass" if score == 100 else "fail", "seconds": 1.5, "tokens": 201,
                "loaded": condition == "skill", "input_sha256": "1" * 64}

    @classmethod
    def batch(cls, day=1, protocol="a", skill=100):
        return {"id": f"run-{day}", "utc": f"2026-12-{day:02d}T12:15:00Z", "revision": f"git-{day}",
                "model": "sample", "client": "codex-cli 1", "effort": "low", "protocol": protocol * 64,
                "attempts": [cls.attempt("rules", "boundary", "plain", 100),
                             cls.attempt("rules", "boundary", "rules", 80),
                             cls.attempt("research-topic", "units", "plain", 0),
                             cls.attempt("research-topic", "units", "rules", 80),
                             cls.attempt("research-topic", "units", "skill", skill)]}


class ReportTests(unittest.TestCase):
    def test_baseline_separates_rules_and_skill_effects_including_failed_checks(self):
        # Given two research questions and a separate rules comparison.
        batch = Evaluation.batch()
        batch["attempts"] += [Evaluation.attempt("research-topic", "counts", arm, 80)
                              for arm in ("plain", "rules", "skill")]
        batch["attempts"][-1].update(tokens=None, loaded=None)
        # When publishing the first measurement.
        report = render(batch)
        # Then all scored attempts count, including failures at the critical gate.
        self.assertIn("| research-topic | 40.0 | 80.0 | 90.0 | +40.0 | +10.0 | — | — |", report)
        self.assertIn("| rules | 100.0 | 80.0 | — | -20.0 | — | — | — |", report)
        self.assertIn("| Rules + skill | 80 | fail | unknown | 1.5 | — | Correct unit (20, critical) |", report)
        self.assertIn("Baseline for this protocol", report)
        self.assertIn(batch["attempts"][0]["input_sha256"], report)

    def test_only_matching_protocol_has_a_previous_score(self):
        # Given the second run changed the evaluation protocol.
        first = render(Evaluation.batch())
        second = render(Evaluation.batch(2, protocol="b", skill=0), first)
        self.assertIn("Protocol changed", second)
        self.assertIn("| research-topic | 0.0 | 80.0 | 0.0 | +80.0 | -80.0 | — | — |", second)
        # When returning to the first protocol.
        third = render(Evaluation.batch(3, skill=80), second)
        # Then compare against day one and keep both historical points distinct.
        self.assertIn("| research-topic | 0.0 | 80.0 | 80.0 | +80.0 | +0.0 | 100.0 | -20.0 |", third)
        self.assertIn("| git-1 | aaaaaaaaaa | 100.0 | 80.0 |", third)
        self.assertIn("| git-2 | bbbbbbbbbb | 0.0 | 80.0 |", third)

    def test_republishing_the_latest_run_does_not_extend_the_six_point_window(self):
        # Given a full history and an additional run.
        with TemporaryDirectory() as directory:
            path = Path(directory) / "latest.md"
            for day in range(1, 8):
                publish(path, Evaluation.batch(day))
            before = path.read_text()
            # When the same report is republished.
            publish(path, Evaluation.batch(7))
            # Then the oldest point has rolled off exactly once.
            self.assertEqual(before, path.read_text())
            self.assertNotIn("git-1", before)
            for day in range(2, 8):
                self.assertEqual(1, before.count(f"| git-{day} |"))
            self.assertEqual([path], list(path.parent.iterdir()))

    def test_partial_or_unverified_data_does_not_update_history(self):
        # Given an existing report and incomplete measurements.
        with TemporaryDirectory() as directory:
            path = Path(directory) / "latest.md"
            publish(path, Evaluation.batch())
            before = path.read_text()
            incomplete = Evaluation.batch(2)
            incomplete["attempts"].pop()
            for reason in ("error", "unverified", "missing condition"):
                with self.subTest(reason=reason):
                    batch = Evaluation.batch(2)
                    if reason == "missing condition":
                        batch = incomplete
                    else:
                        batch["attempts"][-1].update(status=reason, score=None)
                    # When previewing or attempting publication.
                    preview = render(batch, before)
                    with self.assertRaises(ValueError):
                        publish(path, batch)
                    # Then the prior report survives and there is no misleading aggregate.
                    self.assertIn("Incomplete batch", preview)
                    self.assertNotIn("## Matched scores", preview)
                    self.assertEqual(before, path.read_text())

    def test_older_duplicate_or_conflicting_input_preserves_the_previous_report(self):
        # Given potentially destructive attempts to overwrite the latest result.
        duplicate = Evaluation.batch(4)
        duplicate["attempts"].append(duplicate["attempts"][0])
        before = render(Evaluation.batch(3), render(Evaluation.batch(2)))
        with TemporaryDirectory() as directory:
            path = Path(directory) / "latest.md"
            for bad, previous in [(duplicate, before), (Evaluation.batch(1), before),
                                  (Evaluation.batch(2), before), (Evaluation.batch(3, skill=0), before),
                                  (Evaluation.batch(4), "Damaged report")]:
                with self.subTest(batch=bad["id"]):
                    path.write_text(previous)
                    # When the input is rejected.
                    with self.assertRaises(ValueError):
                        publish(path, bad)
                    # Then the existing report remains intact.
                    self.assertEqual(previous, path.read_text())
