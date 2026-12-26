"""Pure scheduling decisions for an approved multi-card plan."""

import runpy
import unittest

from infrastructure.legacy_runtime import verified_file


STATE = runpy.run_path(str(verified_file("skills/deliver-task/state.py")))
select_action = STATE["select_action"]
Rejected = STATE["Rejected"]


def fixture():
    plan = {"tasks": [
        {"id": "A", "depends_on": [], "edit_conflicts": []},
        {"id": "B", "depends_on": ["A"], "edit_conflicts": []},
        {"id": "C", "depends_on": [], "edit_conflicts": []},
    ]}
    run = {"state": "IMPLEMENTING", "active_plan_ref": "approved",
           "plan_ref": "approved", "reviewed_plan_ref": "approved",
           "claims": [], "blocks": [], "corrections": []}
    return plan, run


class ExecutionSelection(unittest.TestCase):
    def test_independent_branches_and_same_snapshot_never_launches(self):
        # Given two independent cards and a dependent card.
        plan, run = fixture()
        # When selection is repeated without persisting a claim.
        first = select_action(plan, run, verified_receipts=[])
        # Then it requests the same reservation, never a process launch.
        self.assertEqual({"action": "claim", "card": "A"}, first)
        self.assertEqual(first, select_action(plan, run, verified_receipts=[]))
        run["claims"] = [{"card": "A"}]
        self.assertEqual({"action": "claim", "card": "C"}, select_action(plan, run, verified_receipts=[]))
        run["claims"].append({"card": "C"})
        self.assertEqual("wait", select_action(plan, run, verified_receipts=[])["action"])
        run["claims"] = []
        self.assertEqual({"action": "claim", "card": "B"}, select_action(plan, run, verified_receipts=["A", "C"]))

    def test_correction_blocks_descendants_and_keeps_independent_work(self):
        # Given a recorded card requiring correction and an independent card.
        plan, run = fixture()
        run.update(state="FIXING", corrections=["A"], blocks=["A"])
        # When A is blocked, C remains ready, while B waits.
        self.assertEqual({"action": "claim", "card": "C"}, select_action(plan, run, verified_receipts=["A"]))
        run["blocks"] = []
        self.assertEqual({"action": "claim", "card": "A"}, select_action(plan, run, verified_receipts=["A"]))
        run["corrections"] = []
        self.assertEqual({"action": "wait", "reason": "correction target"}, select_action(plan, run, verified_receipts=["A"]))
        self.assertEqual({"action": "claim", "card": "A"}, select_action(plan, run, verified_receipts=["A"], correction_targets=["A"]))
        run["corrections"] = ["A"]
        run["claims"] = [{"card": "A"}]
        self.assertEqual({"action": "claim", "card": "C"}, select_action(plan, run, verified_receipts=["A"]))

    def test_recorded_card_correction_requires_fixing_before_claim(self):
        # Given a recorded card and a requested correction in implementation.
        plan, run = fixture()
        # When selecting a correction before entering FIXING.
        result = select_action(plan, run, verified_receipts=["A"], correction_targets=["A"])
        # Then it cannot request a claim the transition would reject.
        self.assertEqual({"action": "wait", "reason": "correction requires fixing"}, result)
        run["state"] = "FIXING"
        self.assertEqual({"action": "claim", "card": "A"},
                         select_action(plan, run, verified_receipts=["A"], correction_targets=["A"]))

    def test_review_waiting_final_acceptance_and_conflicts(self):
        # Given A conflicts with independent C, and A is claimed.
        plan, run = fixture()
        plan["tasks"][0]["edit_conflicts"] = ["C"]
        run["claims"] = [{"card": "A"}]
        self.assertEqual("wait", select_action(plan, run, verified_receipts=[])["action"])
        # When evidence advances through the handoff, select only permissible steps.
        for state, action in [("CHECKED", "review"), ("REVIEWED", "record"),
                              ("VERIFIED", "ready"), ("READY_FOR_HUMAN_REVIEW", "wait"),
                              ("ACCEPTED", "finished")]:
            run["state"] = state
            self.assertEqual(action, select_action(plan, run, verified_receipts=["A", "B", "C"])["action"])
        run.update(state="IMPLEMENTING", claims=[])
        self.assertEqual({"action": "verify"}, select_action(plan, run, verified_receipts=["A", "B", "C"]))
        run["reviewed_plan_ref"] = "other"
        with self.assertRaises(Rejected):
            select_action(plan, run, verified_receipts=[])


if __name__ == "__main__":
    unittest.main()
