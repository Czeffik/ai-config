import importlib.util
import json
import sqlite3
import unittest
from pathlib import Path


SPEC = importlib.util.spec_from_file_location(
    "delivery_state", Path(__file__).parents[4] / "skills/deliver-task/state.py")
state = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(state)


def context(**changes):
    return dict(dict(id="R1", root="root-a", head="h0", parents="", head_tree="t0",
                     staged_tree="t0", plan_blob="-", path_ok="no"), **changes)


def plan():
    return dict(repository="root-a", base="h0", goal="Deliver", constraints=[],
                acceptance=["Works"], tasks=[dict(id="T1", outcome="Done", allowed_paths=["src"],
                depends_on=[], checks=[dict(command="test", expected="pass")])])


class SavedPlanApprovalTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        state.execute(self.db, "init", ["brief"], context())
        self.db.commit()
        self.run = state.saved_run(self.db, "R1")

    def tearDown(self):
        self.db.close()

    def save(self):
        # The caller owns the transaction containing C12's save and this transition.
        self.db.execute("BEGIN")
        ref = state.save_snapshot(self.db, "R1", "root-a", "h0", plan())
        updated = state.transition_saved_plan(state.saved_run(self.db, "R1"), "save-plan", [ref],
                                              context(snapshot_plan=plan()))
        self.db.execute("UPDATE runs SET payload=? WHERE id='R1'", (json.dumps(updated),))
        self.db.commit()
        self.run = updated
        return ref

    def move(self, action, args, **changes):
        return state.transition_saved_plan(self.run, action, args, context(**changes))

    def test_claim_bound_events_require_transactional_replay(self):
        # Given modern evidence with a worker snapshot or receipt.
        for action in ("check", "review", "record"):
            with self.subTest(action=action), self.assertRaisesRegex(state.Rejected, "transactional replay"):
                state.replay_saved_plan_event(self.run, dict(action=action, args=[], worker_snapshot={}), context())

    def test_save_review_approve_and_replay(self):
        # Given a persisted snapshot and its single revision.
        ref = self.save()
        self.assertEqual(1, self.run["plan_revision"])
        self.assertEqual(plan(), state.load_snapshot(self.db, "R1", ref))
        # When review and explicit authorization name that snapshot.
        self.run = self.move("plan-review", [ref, "reviewer", "reviewed"])
        self.run = self.move("approve", [ref, "human authorization"])
        # Then implementation starts at the same head without completed work.
        self.assertEqual("IMPLEMENTING", self.run["state"])
        self.assertEqual("h0", self.run["head"])
        self.assertFalse(self.run["implemented"])
        with self.assertRaises(state.Rejected):
            self.move("verify", ["h0", "checks"])
        with self.assertRaises(state.Rejected):
            self.move("record", [], head="h1", parents="h0")
        self.assertEqual(["init", "save-plan"], [e["action"] for e in state.history(self.db, "R1")])

    def test_rejects_missing_review_stale_ref_and_wrong_context(self):
        ref = self.save()
        with self.assertRaises(state.Rejected):
            self.move("approve", [ref, "authorization"])
        for changes in (dict(id="R2"), dict(root="other"), dict(head="h1"), dict(staged_tree="changed")):
            with self.subTest(changes=changes), self.assertRaises(state.Rejected):
                self.move("plan-review", [ref, "reviewer", "review"], **changes)
        with self.assertRaises(state.Rejected):
            self.move("plan-review", ["stale", "reviewer", "review"])
        self.run = self.move("plan-review", [ref, "reviewer", "review"])
        for changes in (dict(id="R2"), dict(root="other"), dict(head="h1"), dict(staged_tree="changed")):
            with self.subTest(changes=changes), self.assertRaises(state.Rejected):
                self.move("approve", [ref, "authorization"], **changes)
        with self.assertRaises(state.Rejected):
            self.move("approve", ["stale", "authorization"])

    def test_question_and_replan_preserve_work_and_invalidate_consent(self):
        ref = self.save()
        self.run = self.move("ask", ["Which behavior?"])
        self.run = dict(self.run, workers=[dict(name="worker", path="src")])
        self.run = self.move("replan", ["change"])
        self.assertEqual("WAITING_FOR_DECISION", self.run["state"])
        self.assertEqual("Which behavior?", self.run["question"])
        self.assertEqual([dict(name="worker", path="src")], self.run["workers"])
        with self.assertRaises(state.Rejected):
            self.move("plan-review", [ref, "reviewer", "review"])
        self.run = self.move("decide", ["answer"])
        with self.assertRaises(state.Rejected):
            self.move("approve", [ref, "old authorization"])
        with self.assertRaises(state.Rejected):
            self.move("plan-review", [ref, "reviewer", "review"])

    def test_persisted_events_replay_and_new_snapshot_invalidates_old_review(self):
        initial = self.run.copy()
        ref = self.save()
        events = [("plan-review", [ref, "reviewer", "review"]),
                  ("approve", [ref, "human authorization"])]
        for action, args in events:
            self.run = self.move(action, args)
            self.db.execute("INSERT INTO events VALUES (?,?)", ("R1", json.dumps(dict(action=action, args=args))))
        self.db.commit()
        replayed = initial
        history = state.history(self.db, "R1")
        for event in history[1:]:
            snapshot = state.load_snapshot(self.db, "R1", event["ref"]) if event["action"] == "save-plan" else None
            replayed = state.replay_saved_plan_event(replayed, event, context(), snapshot)
        self.assertEqual(history, state.history(self.db, "R1"))
        self.assertEqual(1, replayed["plan_revision"])
        self.assertEqual(self.run, replayed)
        # C12b changes active_plan_ref atomically with the saved revision.
        saved = state.replay_saved_plan_event(initial, history[1], context(), plan())
        stale = dict(saved, plan_revision=2, active_plan_ref="new-ref")
        with self.assertRaises(state.Rejected):
            state.transition_saved_plan(stale, "plan-review", [ref, "reviewer", "review"], context())
        reviewed = state.transition_saved_plan(saved, "plan-review", events[0][1], context())
        with self.assertRaises(state.Rejected):
            state.transition_saved_plan(dict(reviewed, active_plan_ref="new-ref"), "approve", events[1][1], context())

    def test_actual_second_snapshot_supersedes_review_and_approval(self):
        # Given a saved and reviewed first version.
        first = self.save()
        reviewed = self.move("plan-review", [first, "reviewer", "review"])
        # When C12 saves a second version from the persisted planning state.
        self.db.execute("BEGIN")
        second = state.save_snapshot(self.db, "R1", "root-a", "h0", plan())
        persisted = state.saved_run(self.db, "R1")
        self.assertNotEqual(first, second)
        self.assertEqual(2, persisted["plan_revision"])
        self.assertEqual(second, persisted["active_plan_ref"])
        with self.assertRaises(state.Rejected):
            state.transition_saved_plan(persisted, "plan-review", [first, "reviewer", "review"], context())
        with self.assertRaises(state.Rejected):
            state.transition_saved_plan(dict(reviewed, active_plan_ref=persisted["active_plan_ref"],
                                             plan_revision=persisted["plan_revision"]),
                                        "approve", [first, "authorization"], context())
        updated = state.transition_saved_plan(persisted, "save-plan", [second], context(snapshot_plan=plan()))
        self.assertEqual(2, updated["plan_revision"])
        updated = state.transition_saved_plan(updated, "plan-review", [second, "reviewer", "review"], context())
        approved = state.transition_saved_plan(updated, "approve", [second, "authorization"], context())
        self.assertEqual("IMPLEMENTING", approved["state"])
        replanned = state.transition_saved_plan(approved, "replan", ["change"], context())
        self.assertIsNone(replanned["active_plan_ref"])
        self.db.rollback()

    def test_rejected_save_rolls_back_snapshot_and_revision(self):
        self.db.execute("BEGIN")
        ref = state.save_snapshot(self.db, "R1", "root-a", "h0", plan())
        with self.assertRaises(state.Rejected):
            state.transition_saved_plan(state.saved_run(self.db, "R1"), "save-plan", [ref],
                                        context(staged_tree="changed", snapshot_plan=plan()))
        self.db.rollback()
        self.assertEqual(0, state.saved_run(self.db, "R1")["plan_revision"])
        self.assertEqual(["init"], [e["action"] for e in state.history(self.db, "R1")])
        with self.assertRaises(state.Rejected):
            state.load_snapshot(self.db, "R1", ref)


if __name__ == "__main__":
    unittest.main()
