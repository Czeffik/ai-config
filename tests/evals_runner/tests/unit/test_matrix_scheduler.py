"""Verify grouping of pending decision slots without starting any sessions."""

from types import SimpleNamespace
import unittest

from infrastructure.matrix_run import pending_cases


class MatrixPendingCases(unittest.TestCase):
    def test_partial_cells_keep_slot_order_and_group_by_suite_and_case(self):
        # Given two suites sharing a case name and saved receipts between pending slots.
        rules = SimpleNamespace(suite="rules", name="scope")
        skill = SimpleNamespace(suite="sample", name="scope")
        complete = SimpleNamespace(suite="rules", name="other")
        trials = [(rules, "plain"), (rules, "rules"), (skill, "skill"), (skill, "rules"),
                  (skill, "plain"), (complete, "plain"), (complete, "rules")]
        records = [{}, None, None, {}, None, {}, {}]

        # When grouping the remaining slots, then missing controls retain their original indices.
        self.assertEqual([[2], [3, 5]], [list(group) for group in pending_cases(trials, records)])

    def test_entirely_completed_cell_has_no_pending_groups(self):
        # Given a recorded attempt, when grouping remaining slots, then no case is scheduled.
        case = SimpleNamespace(suite="rules", name="scope")
        self.assertFalse(pending_cases([(case, "plain")], [{}]))
