"""Grade submitted, public and hidden test receipts independently of Docker."""

import unittest

from domain.delivery_checks import verdict
from fixtures.delivery_receipt import receipt


class DeliveryReceiptTest(unittest.TestCase):
    def test_a_forged_submission_marker_cannot_establish_an_independent_pass(self):
        # Given output indistinguishable from a genuine successful run of submitted tests.
        output = "DELIVERY [12, 12, true, false, false]\n"
        # When grading that record, then retain it only as a self-report.
        self.assertEqual(("reported", 12, 12), verdict("submitted", 0, output))
        self.assertEqual(("fail", 2, 3), verdict("submitted", *receipt(3, 2, False)))

    def test_only_complete_results_support_a_pass(self):
        # Given partial counts, a per-command timeout or ambiguous output.
        _, record = receipt(7, 7)
        for outcome in (receipt(6, 6), receipt(7, 6, False, timeout=True), (0, "OK"),
                        (0, record + record), (1, record), (0, "DELIVERY [7,7,1,0,0]")):
            # When deciding the verdict, then missing or contradictory evidence remains open.
            with self.subTest(outcome=outcome):
                self.assertEqual("unverified", verdict("hidden", *outcome)[0])
        self.assertEqual(("fail", 0, 0), verdict("submitted", *receipt(0, 0)))

    def test_only_terminal_well_typed_counts_can_prove_independent_success(self):
        # Given a complete public suite and variants that no longer establish its outcome.
        _, record = receipt(2, 2)
        # When reading the original receipt, then the expected count matches the public contract.
        self.assertEqual(("pass", 2, 2), verdict("public", 0, record))
        for output in (record + "more output", "DELIVERY [", "DELIVERY [2, true, true, false, false]",
                       receipt(2, -1)[1], receipt(2, 3)[1], receipt(2, 1)[1], receipt(2, 2, skipped=True)[1]):
            with self.subTest(output=output):
                # Then ambiguous or incomplete outcomes cannot prove success.
                self.assertEqual("unverified", verdict("public", 0, output)[0])

    def test_infrastructure_exit_precedes_a_passing_test_receipt(self):
        # Given a valid hidden-suite receipt from a failed container invocation.
        _, record = receipt(7, 7)
        for exit_code in (125, 126, 127):
            with self.subTest(exit_code=exit_code):
                # When grading, then the infrastructure failure remains visible.
                self.assertEqual(("error", 0, 7), verdict("hidden", exit_code, record))
