"""Verify that planner output alone cannot authorize an implementation."""

import json
import unittest

from domain.experiment_planning import planning_state, reviewed_state


class PlanEligibility(unittest.TestCase):
    def test_partial_or_contradictory_candidates_are_blocked(self):
        # Given successful clients with malformed or incomplete plans.
        draft = {"status": "candidate", "plan": "Plan", "blocking": [], "questions": []}
        for changes in ({"plan": " "}, {"blocking": ["No evidence"]}, {"questions": ["Decide?"]},
                        {"status": "ready_for_approval"}, {"status": "needs_decision", "questions": [" "]},
                        {"review": "pass"}):
            # When assessing eligibility, then none can proceed to authorization.
            with self.subTest(changes=changes):
                self.assertEqual("blocked", planning_state(json.dumps({**draft, **changes})).state)
        self.assertEqual("review_failed", planning_state(json.dumps(dict(draft, status="review_failed"))).state)

    def test_only_a_distinct_reviewer_can_pass_the_exact_unblocked_plan(self):
        # Given an apparent pass.
        review = {"ref": "current", "summary": "Verified scope", "blocking": [], "verdict": "pass"}
        # When review evidence is absent, stale, contradictory or authored by the planning team, then fail.
        for reviewer, changes in ((None, {}), ("planner", {}), ("reviewer", {"ref": "old"}),
                                  ("reviewer", {"blocking": ["Open question"]}), ("reviewer", {"summary": ""})):
            with self.subTest(reviewer=reviewer, changes=changes):
                reply = json.dumps({**review, **changes})
                self.assertEqual("review_failed", reviewed_state(reply, "current", reviewer, {"planner"}))
        self.assertEqual("review_failed", reviewed_state("Looks good", "current", "reviewer", {"planner"}))
        self.assertEqual("ready_for_approval", reviewed_state(json.dumps(review), "current", "reviewer", {"planner"}))
