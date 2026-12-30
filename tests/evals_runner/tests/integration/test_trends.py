"""Check the read-only preview of a matched decision batch."""

import unittest

from interfaces.trends import render


class Evaluation:
    @staticmethod
    def attempt(suite, case, condition, score):
        checks = [{"name": "Correct unit", "weight": 20, "critical": True, "status": "pass" if score == 100 else "fail"},
                  {"name": "Correct count", "weight": 80, "critical": False, "status": "pass" if score else "fail"}]
        return {"suite": suite, "case": case, "condition": condition, "score": score, "checks": checks,
                "status": "pass" if score == 100 else "fail", "seconds": 1.5, "tokens": 201,
                "loaded": condition == "skill", "input_sha256": "1" * 64}

    @classmethod
    def batch(cls):
        return {"id": "run-1", "utc": "2026-12-01T12:15:00Z", "revision": "git-1",
                "model": "sample", "client": "codex-cli 1", "effort": "low", "protocol": "a" * 64,
                "attempts": [cls.attempt("rules", "boundary", "plain", 100),
                             cls.attempt("rules", "boundary", "rules", 80),
                             cls.attempt("research-topic", "units", "plain", 0),
                             cls.attempt("research-topic", "units", "rules", 80),
                             cls.attempt("research-topic", "units", "skill", 100)]}


class ReportTests(unittest.TestCase):
    def test_baseline_separates_rules_and_skill_effects_including_failed_checks(self):
        # Given two research questions and a separate rules comparison.
        batch = Evaluation.batch()
        batch["attempts"] += [Evaluation.attempt("research-topic", "counts", arm, 80)
                              for arm in ("plain", "rules", "skill")]
        batch["attempts"][-1].update(tokens=None, loaded=None)
        # When displaying the measurement.
        report = render(batch)
        # Then all scored attempts count, including failures at the critical gate.
        self.assertIn("| research-topic | 40.0 | 80.0 | 90.0 | +40.0 | +10.0 |", report)
        self.assertIn("| rules | 100.0 | 80.0 | — | -20.0 | — |", report)
        self.assertIn("| Rules + skill | 80 | fail | unknown | 1.5 | — | Correct unit (20, critical) |", report)
        self.assertNotIn("evaluation-history", report)
        self.assertIn(batch["attempts"][0]["input_sha256"], report)

    def test_missing_or_unverified_attempts_disable_aggregate_scores(self):
        for reason in ("error", "unverified", "missing condition"):
            with self.subTest(reason=reason):
                batch = Evaluation.batch()
                if reason == "missing condition":
                    batch["attempts"].pop()
                else:
                    batch["attempts"][-1].update(status=reason, score=None)

                preview = render(batch)

                self.assertIn("Incomplete batch", preview)
                self.assertNotIn("## Matched scores", preview)

    def test_duplicate_attempts_cannot_skew_the_mean(self):
        batch = Evaluation.batch()
        batch["attempts"].append(batch["attempts"][0])
        with self.assertRaisesRegex(ValueError, "Duplicate observation"):
            render(batch)
