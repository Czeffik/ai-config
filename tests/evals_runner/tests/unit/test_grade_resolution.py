"""Resolve conflicting evidence before using a client run or assessment file."""

import unittest

from domain.grading import resolve_score, task_status


class GradeResolutionTest(unittest.TestCase):
    def test_confirmed_failures_win_and_only_open_checks_can_be_promoted(self):
        # Given separate automatic and independent findings on the same criterion.
        for automatic, independent, status, method in (
            ("fail", "pass", "fail", "automatic"),
            ("fail", "fail", "fail", "automatic"),
            ("pass", "fail", "fail", "independent"),
            ("pass", "unverified", "pass", "automatic"),
            ("unverified", "pass", "pass", "independent"),
            ("unverified", "fail", "fail", "independent"),
            ("unverified", "unverified", "unverified", "automatic"),
        ):
            with self.subTest(automatic=automatic, independent=independent):
                observed = {"routing": {"status": automatic, "evidence": "trace"}}
                review = {"routing": {"status": independent, "evidence": "review"}}
                # When reconciling, then the result names the evidence that actually decided it.
                result = resolve_score("routing", observed, review, "assessment.json")
                evidence = "trace" if method == "automatic" else "review"
                self.assertEqual({"status": status, "method": method, "evidence": evidence}, result)

    def test_success_requires_all_checks_and_a_clean_client_exit(self):
        # Given one successful check and another that may be missing or contradicted.
        for other, exit_code, expected in (
            ("pass", 0, "pass"),
            ("pass", 1, "unverified"),
            ("unverified", 0, "unverified"),
            ("fail", 0, "fail"),
            ("fail", 1, "fail"),
        ):
            with self.subTest(other=other, exit_code=exit_code):
                checks = {"routing": {"status": "pass"}, "findings": {"status": other}}
                # When grading, then a confirmed failure takes precedence over a client error.
                self.assertEqual(expected, task_status(checks, exit_code))
