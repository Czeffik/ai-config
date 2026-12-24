import importlib.util
import io
import json
import os
import sqlite3
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).parents[4] / "skills" / "deliver-task" / "state.py"
SPEC = importlib.util.spec_from_file_location("pipeline_state", SCRIPT)
state = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(state)


def context(**changes):
    values = dict(id="R1", root="root-a", head="h0", parents="", head_tree="t0",
                  staged_tree="t0", plan_blob="-", path_ok="no")
    values.update(changes)
    return values


class PipelineStateTests(unittest.TestCase):
    def test_claim_follows_recorded_and_fixing_lifecycle(self):
        # Given an approved plan whose implementation has already been recorded.
        plan = dict(repository="root-a", base="h0", goal="Deliver", constraints=[],
                    acceptance=["Works"], tasks=[dict(id="A", outcome="Done", allowed_paths=["src"],
                    depends_on=[], checks=[dict(command="test", expected="pass")])])
        with sqlite3.connect(":memory:") as db:
            def execute(action, args, data=None):
                result = state.execute(db, action, args, context(), data)
                db.commit()
                return result
            execute("init", ["brief"])
            ref = execute("save-plan", [], json.dumps(plan))
            execute("plan-review", [ref, "reviewer", "reviewed"])
            execute("approve", [ref, "approved"])
            run = state.saved_run(db, "R1")
            run["implemented"] = True
            db.execute("UPDATE runs SET payload=? WHERE id=?", (json.dumps(run), "R1"))
            db.commit()
            with self.assertRaisesRegex(state.Rejected, "already recorded"):
                state.execute(db, "claim", ["worker", "A", "/worker"], context())
            db.rollback()
            execute("fix", ["correction"])
            self.assertEqual("h0", execute("claim", ["worker", "A", "/worker"]))

    def test_chat_prompt_only_points_to_supported_resume_phases(self):
        # Given representative workflow states, display only actionable chat commands.
        run = state.transition_saved_plan(None, "init", ["brief"], context())
        for phase in ("PLANNING", "WAITING_FOR_DECISION", "WAITING_FOR_APPROVAL", "IMPLEMENTING", "FIXING", "CHECKED", "REVIEWED", "VERIFIED", "READY_FOR_HUMAN_REVIEW", "ACCEPTED"):
            with self.subTest(phase=phase):
                output = io.StringIO()
                with redirect_stdout(output):
                    state.display(dict(run, state=phase), False)
                expected = ("$deliver-task Resume R1" if phase in {"PLANNING", "WAITING_FOR_DECISION", "WAITING_FOR_APPROVAL"}
                            else "$implement-change R1" if phase in {"IMPLEMENTING", "FIXING"} else None)
                if expected:
                    self.assertIn(expected, output.getvalue())
                else:
                    self.assertNotIn("Chat ", output.getvalue())

    def test_recorded_implementation_requires_verification_or_explicit_fix(self):
        # Given an approved one-card plan and a reviewed direct-child implementation.
        plan = dict(repository="root-a", base="h0", goal="Deliver", constraints=[],
                    acceptance=["Works"], tasks=[dict(id="T1", outcome="Done", allowed_paths=["src"],
                    depends_on=[], checks=[dict(command="test", expected="pass")])])
        with sqlite3.connect(":memory:") as db:
            def execute(action, args, ctx, data=None):
                result = state.execute(db, action, args, ctx, data)
                db.commit()
                return result

            execute("init", ["brief"], context())
            ref = execute("save-plan", [], context(), json.dumps(plan))
            execute("plan-review", [ref, "reviewer", "reviewed"], context())
            execute("approve", [ref, "approved"], context())
            execute("worker", ["worker", "path"], context())
            staged = context(staged_tree="t1", worker_head="h0", worker_tree="t1", worker_base="t0")
            execute("check", ["t1", "passed"], staged)
            execute("review", ["t1", "reviewer", "reviewed"], staged)
            committed = context(head="h1", parents="h0", head_tree="t1", staged_tree="t1")
            execute("record", [], committed)
            # When resuming, the committed work is visible and cannot be assigned twice.
            resumed = execute("resume", [], committed)
            self.assertTrue(resumed["implemented"])
            for action, args in (("eligible", ["another"]), ("worker", ["another", "path"])):
                with self.subTest(action=action), self.assertRaisesRegex(state.Rejected, "already recorded"):
                    state.execute(db, action, args, committed)
                db.rollback()
            # An explicit correction permits a new assignment; verification remains available otherwise.
            self.assertEqual("VERIFIED", execute("verify", ["h1", "verified"], committed)["state"])
            execute("fix", ["correction"], committed)
            self.assertEqual("FIXING", execute("worker", ["another", "path"], committed)["state"])

    def test_missing_or_changed_snapshot_blocks_review_approval_and_dispatch(self):
        # Given a saved plan at each gate, corrupt or remove its active content.
        plan = dict(repository="root-a", base="h0", goal="Deliver", constraints=[],
                    acceptance=["Works"], tasks=[dict(id="T1", outcome="Done", allowed_paths=["src"],
                    depends_on=[], checks=[dict(command="test", expected="pass")])])
        for action in ("plan-review", "approve", "eligible", "worker"):
            for damage in ("delete", "change"):
                with self.subTest(action=action, damage=damage), sqlite3.connect(":memory:") as db:
                    state.execute(db, "init", ["brief"], context()); db.commit()
                    ref = state.execute(db, "save-plan", [], context(), json.dumps(plan)); db.commit()
                    if action != "plan-review":
                        state.execute(db, "plan-review", [ref, "reviewer", "reviewed"], context()); db.commit()
                    if action in {"eligible", "worker"}:
                        state.execute(db, "approve", [ref, "approved"], context()); db.commit()
                    if damage == "delete":
                        db.execute("DELETE FROM plan_snapshots WHERE ref=?", (ref,))
                    else:
                        db.execute("UPDATE plan_snapshots SET content=? WHERE ref=?", (json.dumps(dict(plan, goal="changed")), ref))
                    db.commit()
                    before = list(db.iterdump())
                    args = {"plan-review": [ref, "reviewer", "reviewed"], "approve": [ref, "approved"],
                            "eligible": ["worker"], "worker": ["worker", "path"]}[action]
                    with self.assertRaisesRegex(state.Rejected, "Snapshot missing or invalid"):
                        state.execute(db, action, args, context())
                    db.rollback()
                    self.assertEqual(before, list(db.iterdump()))

    def test_legacy_runs_remain_readable_but_never_advance_or_change(self):
        # Given records created before saved-plan routing, including an approved plan.
        for phase in ("PLANNING", "IMPLEMENTING", "CHECKED", "REVIEWED"):
            with self.subTest(phase=phase), sqlite3.connect(":memory:") as db:
                legacy = state.transition(None, "init", ["legacy"], context())
                legacy.update(state=phase, plan_blob="approved-blob", workers=[dict(name="worker", path="worker")])
                db.execute("CREATE TABLE runs (id TEXT PRIMARY KEY, payload TEXT NOT NULL)")
                db.execute("CREATE TABLE events (id TEXT, payload TEXT NOT NULL)")
                db.execute("INSERT INTO runs VALUES (?,?)", ("R1", json.dumps(legacy)))
                db.execute("INSERT INTO events VALUES (?,?)", ("R1", json.dumps(dict(action="init"))))
                db.commit()
                before = list(db.iterdump())
                # When a command observes a changed approved plan or tries to save a new one.
                for action, args, data in (("check", ["t1", "check"], None),
                                           ("replan", ["recovery"], None),
                                           ("save-plan", [], "{}")):
                    with self.assertRaisesRegex(state.Rejected, "Unsupported legacy run"):
                        state.execute(db, action, args, context(plan_blob="modified-blob", staged_tree="t1"), data)
                    db.rollback()
                    self.assertEqual(before, list(db.iterdump()))
                # Then inspection still works and reports the original record.
                self.assertEqual(phase, state.execute(db, "status", [], context())["state"])
                db.rollback()

    def test_snapshots_survive_reopening_and_fail_closed(self):
        # Given two registered runs and a valid plan in a private database.
        plan = dict(repository="root-a", base="h0", goal="Deliver", constraints=[],
                    acceptance=["Works"], tasks=[dict(id="T1", outcome="Done",
                    allowed_paths=["src"], depends_on=[],
                    checks=[dict(command="test", expected="pass")])])
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "state.sqlite"
            with sqlite3.connect(path) as db:
                state.execute(db, "init", ["first"], context())
                db.commit()
                state.execute(db, "init", ["second"], context(id="R2"))
                db.commit()
                ref1 = state.save_snapshot(db, "R1", "root-a", "h0", plan)
                ref2 = state.save_snapshot(db, "R1", "root-a", "h0", plan)
                other = state.save_snapshot(db, "R2", "root-a", "h0", plan)
                self.assertNotEqual(ref1, ref2)
                self.assertNotEqual(ref1, other)
            # When the database is reopened, both versions remain accessible only to their run.
            with sqlite3.connect(path) as db:
                self.assertEqual(plan, state.load_snapshot(db, "R1", ref1))
                self.assertEqual(plan, state.load_snapshot(db, "R1", ref2))
                self.assertEqual(plan, state.load_snapshot(db, "R2", other))
                for ident, ref in (("R2", ref1), ("R1", other), ("R1", "absent")):
                    with self.subTest(ident=ident, ref=ref), self.assertRaises(state.Rejected):
                        state.load_snapshot(db, ident, ref)
                before = state.history(db, "R1")
                with self.assertRaises(state.Rejected):
                    state.save_snapshot(db, "R1", "root-a", "h0", dict(plan, goal=""))
                self.assertEqual(before, state.history(db, "R1"))
                self.assertEqual(2, state.saved_run(db, "R1")["plan_revision"])
                db.execute("UPDATE plan_snapshots SET content=? WHERE id=? AND ref=?",
                           (json.dumps(dict(plan, goal="tampered")), "R1", ref1))
                with self.assertRaises(state.Rejected):
                    state.load_snapshot(db, "R1", ref1)
                db.execute("DELETE FROM plan_snapshots WHERE id=? AND ref=?", ("R1", ref2))
                with self.assertRaises(state.Rejected):
                    state.load_snapshot(db, "R1", ref2)

    def test_card_projection_excludes_siblings_and_history(self):
        # Given a synthetic two-card snapshot, independent of one-card admission.
        first = dict(id="A", outcome="Refunds", allowed_paths=["refunds"], depends_on=[],
                     checks=[dict(command="test refunds", expected="pass")])
        second = dict(id="B", outcome="History", allowed_paths=["history"], depends_on=["A"],
                      checks=[dict(command="test history", expected="pass")],
                      decisions=["Use records"], predecessor_evidence=["A/evidence"],
                      interfaces=["refund API"])
        plan = dict(repository="root-a", base="h0", goal="Deliver", constraints=[],
                    acceptance=["Works"], tasks=[first, second])
        with sqlite3.connect(":memory:") as db:
            state.execute(db, "init", ["brief"], context())
            db.commit()
            old = state.save_snapshot(db, "R1", "root-a", "h0", dict(plan, tasks=[first]))
            first["outcome"] = "UNRELATED_SENTINEL"
            ref = state.snapshot_reference("R1", 2, "h0", plan)
            db.execute("INSERT INTO plan_snapshots VALUES (?,?,?,?,?)",
                       ("R1", 2, "h0", ref, json.dumps(plan)))
            run = state.saved_run(db, "R1")
            db.execute("UPDATE runs SET payload=? WHERE id=?",
                       (json.dumps(dict(run, plan_revision=2, head="h1", active_plan_ref=ref)), "R1"))
            db.execute("INSERT INTO events VALUES (?,?)", ("R1", json.dumps({"sentinel": "HISTORY_SENTINEL"})))

            # When the dependent card is requested, then only its scoped data is returned.
            result = state.read_card(db, "R1", ref, "B")
            self.assertEqual(dict(id="B", ref=ref, depends_on=["A"], outcome="History", repository="root-a",
                                  goal="Deliver", constraints=[], acceptance=["Works"], head="h1", base="h0",
                                  allowed_paths=["history"], checks=second["checks"],
                                  decisions=["Use records"], predecessor_evidence=["A/evidence"],
                                  interfaces=["refund API"]), result)
            self.assertNotIn("UNRELATED_SENTINEL", json.dumps(result))
            self.assertNotIn("HISTORY_SENTINEL", json.dumps(result))
            self.assertEqual(plan, state.load_snapshot(db, "R1", ref, one_card=False))
            for invalid_ref, card_id in ((ref, "missing"), (old, "A"), ("missing", "B")):
                with self.subTest(ref=invalid_ref, card=card_id), self.assertRaises(state.Rejected):
                    state.read_card(db, "R1", invalid_ref, card_id)

    def test_replan_invalidates_card_reference_but_retains_snapshot(self):
        # Given a saved plan that is currently available for a card read.
        card = dict(id="A", outcome="Refunds", allowed_paths=["refunds"], depends_on=[],
                    checks=[dict(command="test refunds", expected="pass")])
        plan = dict(repository="root-a", base="h0", goal="Deliver", constraints=[],
                    acceptance=["Works"], tasks=[card])
        with sqlite3.connect(":memory:") as db:
            state.execute(db, "init", ["brief"], context())
            db.commit()
            ref = state.save_snapshot(db, "R1", "root-a", "h0", plan)
            self.assertEqual("A", state.read_card(db, "R1", ref, "A")["id"])

            # When replanning, the old reference can no longer assign a card.
            state.execute(db, "replan", ["change scope"], context())
            with self.assertRaisesRegex(state.Rejected, "Stale snapshot reference"):
                state.read_card(db, "R1", ref, "A")
            # The historical snapshot remains available and a new save reactivates reads.
            self.assertEqual(plan, state.load_snapshot(db, "R1", ref))
            new_ref = state.save_snapshot(db, "R1", "root-a", "h0", plan)
            self.assertNotEqual(ref, new_ref)
            self.assertEqual("A", state.read_card(db, "R1", new_ref, "A")["id"])

    def test_snapshot_rejects_old_record_and_rolls_back_failed_event(self):
        # Given an old record and a current record with a failing event insert.
        plan = dict(repository="root-a", base="h0", goal="Deliver", constraints=[],
                    acceptance=["Works"], tasks=[dict(id="T1", outcome="Done",
                    allowed_paths=["src"], depends_on=[],
                    checks=[dict(command="test", expected="pass")])])
        with sqlite3.connect(":memory:") as db:
            state.execute(db, "init", ["brief"], context())
            db.commit()
            original = state.saved_run(db, "R1")
            old = dict(original)
            del old["snapshot_version"]
            db.execute("UPDATE runs SET payload=? WHERE id='R1'", (json.dumps(old),))
            with self.assertRaisesRegex(state.Rejected, "Unsupported"):
                state.save_snapshot(db, "R1", "root-a", "h0", plan)
            self.assertEqual(old, state.saved_run(db, "R1"))
            db.execute("UPDATE runs SET payload=? WHERE id='R1'", (json.dumps(original),))
            db.execute("CREATE TRIGGER reject_event BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'rejected'); END")
            before = state.history(db, "R1")
            with self.assertRaises(sqlite3.IntegrityError):
                state.save_snapshot(db, "R1", "root-a", "h0", plan)
            self.assertEqual(original, state.saved_run(db, "R1"))
            self.assertEqual(before, state.history(db, "R1"))
            with self.assertRaises(state.Rejected):
                state.load_snapshot(db, "R1", state.snapshot_reference("R1", 1, "h0", plan))

    def test_pure_flow_enforces_plan_review_and_approval_tree(self):
        # Given a new delivery and an unstaged plan.
        run = state.transition(None, "init", ["brief"], context())
        with self.assertRaisesRegex(state.Rejected, "staged plan"):
            state.transition(run, "plan-review", ["pt", "reviewer", "looks good"], context())

        # When only the plan is staged and reviewed.
        staged = context(staged_tree="pt", plan_blob="pb", path_ok="yes")
        run = state.transition(run, "plan-review", ["pt", "reviewer", "reviewed"], staged)
        # Then only the approved tree in one direct child may advance the run.
        with self.assertRaisesRegex(state.Rejected, "differs"):
            state.transition(run, "approve", ["other", "approved"], staged)
        run = state.transition(run, "approve", ["pt", "approved"], staged)
        commit = context(head="h1", parents="h0", head_tree="pt", staged_tree="pt", plan_blob="pb")
        for mismatch in (dict(parents="h0 other"), dict(parents="older"),
                         dict(staged_tree="extra", head_tree="extra")):
            with self.subTest(mismatch=mismatch), self.assertRaisesRegex(state.Rejected, "one direct child"):
                state.transition(run, "record", [], {**commit, **mismatch})
        run = state.transition(run, "record", [], commit)
        self.assertEqual("IMPLEMENTING", run["state"])

    def test_check_review_fix_and_verification_gates(self):
        # Given a worker assigned to a recorded plan.
        run = state.transition(None, "init", ["brief"], context())
        run.update(state="IMPLEMENTING", plan_blob="pb", head="h1", workers=[{"name": "worker-a"}])
        with self.assertRaisesRegex(state.Rejected, "nonempty staged"):
            state.transition(run, "check", ["-", "passed"], context(head="h1", plan_blob="pb"))
        # When a staged change passes the checks.
        current = context(head="h1", staged_tree="ct", plan_blob="pb")
        checked = state.transition(run, "check", ["ct", "tests pass"], current)
        # Then revision and reviewer evidence are mandatory for the next checkpoint.
        with self.assertRaisesRegex(state.Rejected, "worker"):
            state.transition(checked, "review", ["ct", "worker-a", "ok"], current)
        with self.assertRaisesRegex(state.Rejected, "Plan changed"):
            state.transition(checked, "review", ["ct", "independent", "ok"], dict(current, plan_blob="p2"))
        reviewed = state.transition(checked, "review", ["ct", "independent", "reviewed"], current)
        with self.assertRaisesRegex(state.Rejected, "must not be blank"):
            state.transition(reviewed, "fix", ["  "], current)
        fixing = state.transition(reviewed, "fix", ["review finding"], current)
        self.assertEqual("FIXING", fixing["state"])
        with self.assertRaisesRegex(state.Rejected, "Stale HEAD"):
            state.transition(fixing, "verify", ["h1", "verified"], context(head="h2", plan_blob="pb"))

    def test_human_feedback_invalidates_handoff_and_requires_a_new_reviewed_change(self):
        # Given a verified implementation awaiting human review.
        current = context(head="h2", head_tree="ct", staged_tree="ct", plan_blob="pb")
        run = state.transition(None, "init", ["brief"], context())
        run.update(state="VERIFIED", head="h2", plan_blob="pb", implemented=True)
        ready = state.transition(run, "ready", ["h2", "Walkthrough"], current)
        # When a human requests a correction.
        fixing = state.transition(ready, "fix", ["Missing boundary case"], current)
        # Then the earlier walkthrough and verification cannot be reused.
        self.assertIsNone(fixing["walkthrough"])
        for action in ("accept", "ready", "verify"):
            with self.subTest(action=action), self.assertRaises(state.Rejected):
                state.transition(fixing, action, ["h2", "Evidence"], current)
        with self.assertRaisesRegex(state.Rejected, "Register a worker"):
            state.transition(fixing, "check", ["edit", "Checks"], dict(current, staged_tree="edit"))

    def test_cli_persists_only_successful_events_across_connections(self):
        # Given a private test database.
        with tempfile.TemporaryDirectory() as temp:
            self.enterContext(patch.object(state, "STATE_PATH", Path(temp) / "runs.sqlite3"))
            self.enterContext(patch.dict(os.environ, AI_DELIVERY_FORMAT="json"))

            def invoke(action, ident="R1", *args):
                output = io.StringIO()
                argv = [action, ident, "root-a", "h0", "-", "t0", "t0", "-", "no", *args]
                with redirect_stdout(output):
                    code = state.main(argv)
                return code, json.loads(output.getvalue())

            # When a second question is rejected while a decision is open.
            code, payload = invoke("init", "R1", "brief")
            self.assertEqual(0, code)
            self.assertEqual("PLANNING", payload["state"])
            code, payload = invoke("ask", "R1", "Should this wait?")
            self.assertEqual(0, code)
            self.assertEqual("WAITING_FOR_DECISION", payload["state"])
            self.assertEqual(1, invoke("ask", "R1", "Overwrite?")[0])
            # Then the original decision and its history survive reopening.
            code, payload = invoke("status", "R1")
            self.assertEqual(0, code)
            self.assertEqual("Should this wait?", payload["question"])
            self.assertEqual(2, len(payload["events"]))
            self.assertEqual("h0", payload["head"])
            code, payload = invoke("list", "-")
            self.assertEqual("R1", payload["runs"][0]["id"])
            code, payload = invoke("decide", "R1", "Proceed")
            self.assertEqual("PLANNING", payload["state"])


if __name__ == "__main__":
    unittest.main()
