"""Interpret only complete replay supervisor receipts."""

import unittest

from domain.replay_checks import receipt


class ReplayReceipts(unittest.TestCase):
    def test_receipt_distinguishes_suite_outcome_from_witness_counts(self):
        # Given completed runs and consistent counts, then retain all observations.
        self.assertEqual({"status": "reported", "passed": 1, "total": 1,
                          "invocations": 4, "replays": 1, "mutations": 0}, receipt(0, "REPLAY 0 4 1 0\n"))
        self.assertEqual({"status": "fail", "passed": 0, "total": 1,
                          "invocations": 4, "replays": 1, "mutations": 1}, receipt(7, "REPLAY 7 4 1 1\n"))

    def test_missing_inconsistent_or_abnormal_receipts_are_unverified(self):
        # Given absent, malformed, contradictory or abnormal results, then withhold evidence.
        for code, output in [(1, ""), (0, "REPLAY 0 1 1 0"), (0, "REPLAY 0 1 2 0\n"),
                             (1, "REPLAY 1 1 0 1\n"), (1, "REPLAY 0 4 1 1\n"), (137, "REPLAY 137 4 1 1\n"),
                             (0, "printed line\nREPLAY 0 1 1 0\n"), (0, "REPLAY 0 1 1 0\nREPLAY 0 1 1 0\n")]:
            with self.subTest(code=code, output=output):
                self.assertEqual({"status": "unverified", "passed": None, "total": 1,
                                  "invocations": None, "replays": None, "mutations": None}, receipt(code, output))
