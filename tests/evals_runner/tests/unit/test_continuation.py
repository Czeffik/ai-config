import unittest

from domain.continuation import remaining_plan, reservation, verify_link
from domain.trials import digest


class ContinuationTests(unittest.TestCase):
    def setUp(self):
        matrix = [{"id": f"r1-{n}", "round": 1, "variant": name}
                  for n, name in enumerate(("plain", "rules", "skills", "serial", "parallel"), 1)]
        plan = {"matrix": matrix, "factor": "workflow", "max_session_calls_per_attempt": {"parallel": 20},
                "config": {"reporting": {"layout": "wallet"}, "retry": {"limit": 0}, "block": "workflows"}}
        self.plan = {**plan, "plan_sha256": digest(plan)}
        self.original = {"run": "original", "mode": "live", "plan": self.plan, "attempts": matrix[:4]}

    def test_only_the_original_tail_may_be_reserved_once(self):
        # Given four starts including an unresolved fourth.
        tail = remaining_plan(self.original, self.plan)
        self.assertEqual(["parallel"], [e["variant"] for e in tail["matrix"]])
        self.assertEqual(1, tail["max_attempts"])
        followup = {"run": "second", "mode": "live", "plan": tail, "attempts": []}
        entry, = tail["matrix"]
        # When recording the first launch, then a different destination cannot reuse that authorization.
        reserved = reservation(self.original, followup, entry)
        self.assertNotIn("reservations", self.original)
        with self.assertRaises(ValueError):
            reservation(reserved, dict(followup, run="third"), entry)
        with self.assertRaises(ValueError):
            remaining_plan(reserved, self.plan)
        # And only the matching receipt, mode and destination reconcile the attempt.
        receipt = dict(followup, attempts=[entry])
        verify_link(reserved, receipt)
        for change in ({"mode": "offline"}, {"run": "third"}, {"attempts": self.original["attempts"][:1]}):
            with self.assertRaises(ValueError):
                verify_link(reserved, dict(receipt, **change))

    def test_a_started_attempt_and_a_different_plan_are_ineligible(self):
        # Given an original run and inspected plan.
        original = self.original
        # When attempting replacement, then reject changed inputs, completed blocks and changed order.
        with self.assertRaises(ValueError):
            remaining_plan(original, dict(self.plan, plan_sha256="changed"))
        with self.assertRaises(ValueError):
            remaining_plan(dict(original, attempts=self.plan["matrix"]), self.plan)
        tail = remaining_plan(original, self.plan)
        with self.assertRaises(ValueError):
            reservation(original, {"run": "new", "mode": "live", "plan": tail, "attempts": []},
                        original["attempts"][-1])
