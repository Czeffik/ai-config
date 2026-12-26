"""Exercise the local notification receiver and durable attempt history."""

import contextlib
import io
import json
import runpy
import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

from infrastructure.legacy_runtime import verified_file

STATE = runpy.run_path(str(verified_file("skills/deliver-task/state.py")))


class ExecutionNotification(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = str(Path(self.directory.name) / "run.sqlite")
        with sqlite3.connect(self.path) as db:
            db.execute("CREATE TABLE runs (id TEXT PRIMARY KEY, payload TEXT NOT NULL)")
            db.execute("INSERT INTO runs VALUES (?,?)", ("run", json.dumps({"open_questions": [self.question()]})))

    def question(self, generation="first"):
        return {"id": "refund", "generation": generation, "notification_limit": 3,
                "question": "Refund policy?", "consequence": "A and B wait", "recommendation": "Refund",
                "affected_ids": ["A"]}

    def connect(self):
        return sqlite3.connect(self.path, timeout=10)

    def test_state_entry_records_before_delivering(self):
        # Given the real state entry point and an approved A -> B, C plan.
        plan = {"repository": "/repo", "base": "base", "goal": "refunds", "constraints": [],
                "acceptance": ["done"], "tasks": [
                    {"id": card, "outcome": card, "allowed_paths": [card], "depends_on": deps,
                     "checks": [{"command": "check", "expected": "pass"}]}
                    for card, deps in [("A", []), ("B", ["A"]), ("C", [])]]}
        ref = STATE["snapshot_reference"]("run", 1, "head", plan)
        run = {"id": "run", "root": "/repo", "base": "base", "head": "head", "state": "IMPLEMENTING",
               "workflow_version": 1, "snapshot_version": 1, "plan_revision": 1, "active_plan_ref": ref,
               "plan_ref": ref, "reviewed_plan_ref": ref, "claims": [], "workers": [], "implemented": False,
               "blocks": [], "corrections": [], "receipts": [], "open_questions": []}
        with self.connect() as db:
            db.execute("UPDATE runs SET payload=? WHERE id=?", (json.dumps(run), "run"))
            db.execute("CREATE TABLE events (id TEXT, payload TEXT NOT NULL)")
            db.execute("CREATE TABLE plan_snapshots (id TEXT, revision INTEGER, head TEXT, ref TEXT, content TEXT)")
            db.execute("INSERT INTO plan_snapshots VALUES (?,?,?,?,?)", ("run", 1, "head", ref, json.dumps(plan)))
        details = {"question": "Refund policy?", "consequence": "A and B wait", "recommendation": "Refund",
                   "attempt": "attempt-1", "output": "worktree A", "affected_ids": ["A"], "notification_limit": 3}
        entry = STATE["main"]
        globals_ = entry.__globals__
        previous = globals_["STATE_PATH"]
        self.addCleanup(globals_.__setitem__, "STATE_PATH", previous)
        globals_["STATE_PATH"] = Path(self.path)
        notify = globals_["notify_question"]
        defaults = notify.__defaults__
        self.addCleanup(setattr, notify, "__defaults__", defaults)
        def observe_persisted(db, generation, question):
            with self.connect() as observer:
                self.assertEqual(generation, STATE["saved_run"](observer, "run")["open_questions"][0]["generation"])
            STATE["fake_receive"](db, generation, question)
        notify.__defaults__ = (observe_persisted, None)
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            code = entry(["report-question", "run", "/repo", "head", "-", "tree", "tree", "-", "-", "refund", json.dumps(details)])
        self.assertEqual(0, code)
        self.assertEqual("delivered", json.loads(output.getvalue())["notification"])
        with self.connect() as db:
            self.assertEqual(1, len(STATE["saved_run"](db, "run")["open_questions"]))
            self.assertEqual(1, db.execute("SELECT COUNT(*) FROM fake_notifications").fetchone()[0])

    def test_missing_question_argument_returns_usage_error(self):
        # Given either notification command with only a question ID.
        for action in ("report-question", "retry-question"):
            with self.subTest(action=action):
                output = io.StringIO()
                with contextlib.redirect_stdout(output):
                    code = STATE["main"]([action, "run", "/repo", "head", "-", "tree", "tree", "-", "-", "refund"])
                self.assertEqual(1, code)
                self.assertIn("Expected " + action, json.loads(output.getvalue())["error"])

    def test_entry_forwards_public_plan_check_and_review_variants(self):
        entry = STATE["main"]
        cases = [("plan", []), ("plan", ["A"]),
                 ("check", ["tree", "evidence"]), ("check", ["A", "tree", "evidence"]),
                 ("review", ["tree", "reviewer", "evidence"]),
                 ("review", ["A", "tree", "reviewer", "evidence"])]
        for action, args in cases:
            with self.subTest(action=action, args=args), tempfile.TemporaryDirectory() as directory:
                output = io.StringIO()
                with mock.patch.dict(entry.__globals__, STATE_PATH=Path(directory) / "db.sqlite"), \
                     mock.patch.dict(entry.__globals__, execute=mock.Mock(return_value={}), display=mock.Mock()), \
                     contextlib.redirect_stdout(output):
                    code = entry([action, "run", "/repo", "head", "-", "tree", "tree", "-", "-", *args])
                    self.assertEqual(0, code)
                    self.assertEqual(args, entry.__globals__["execute"].call_args.args[2])

    def test_failure_retry_duplicate_and_restart(self):
        # Given a failed local receiver, the question survives and C remains eligible.
        def fail(*args):
            raise OSError("offline")
        with self.connect() as db:
            result = STATE["notify_question"](db, "run", "refund", 3, receiver=fail)
            self.assertEqual("failed", result["notification"])
            run = STATE["saved_run"](db, "run")
            plan = {"tasks": [{"id": "A", "depends_on": []}, {"id": "B", "depends_on": ["A"]},
                              {"id": "C", "depends_on": []}]}
            self.assertEqual({"A", "B"}, STATE["blocked_tasks"](plan, STATE["all_blocked_cards"](run)))
        # When retried after restart, then duplicate attempts do not duplicate receipt or question.
        with self.connect() as db:
            self.assertEqual("delivered", STATE["notify_question"](db, "run", "refund", 3)["notification"])
            self.assertEqual("delivered", STATE["notify_question"](db, "run", "refund", 3)["notification"])
            self.assertEqual(1, db.execute("SELECT COUNT(*) FROM fake_notifications").fetchone()[0])
            self.assertEqual(2, db.execute("SELECT COUNT(*) FROM notification_attempts").fetchone()[0])
            self.assertEqual(1, len(STATE["saved_run"](db, "run")["open_questions"]))

    def test_question_history_replays_identical_generations_and_legacy_data(self):
        # Given identical E26 history followed by reporting, resolving and reusing an ID.
        plan = {"repository": "/repo", "base": "base", "goal": "refunds", "constraints": [],
                "acceptance": ["done"], "tasks": [
                    {"id": "A", "outcome": "A", "allowed_paths": ["A"], "depends_on": [],
                     "checks": [{"command": "check", "expected": "pass"}]}]}
        ref = STATE["snapshot_reference"]("run", 1, "head", plan)
        run = {"id": "run", "root": "/repo", "base": "base", "head": "head", "state": "IMPLEMENTING",
               "workflow_version": 1, "snapshot_version": 1, "plan_revision": 1, "active_plan_ref": ref,
               "plan_ref": ref, "reviewed_plan_ref": ref, "claims": [], "workers": [], "implemented": False,
               "blocks": [], "corrections": [], "receipts": [], "open_questions": []}
        ctx = {"id": "run", "root": "/repo", "head": "head", "head_tree": "tree", "staged_tree": "tree"}
        details = {"question": "Refund?", "consequence": "A waits", "recommendation": "Yes", "attempt": "1",
                   "output": "saved", "affected_ids": ["A"]}
        histories = []
        for name in ("original.sqlite", "replay.sqlite"):
            with sqlite3.connect(str(Path(self.directory.name) / name)) as db:
                db.execute("CREATE TABLE runs (id TEXT PRIMARY KEY, payload TEXT NOT NULL)")
                db.execute("CREATE TABLE events (id TEXT, payload TEXT NOT NULL)")
                db.execute("CREATE TABLE plan_snapshots (id TEXT, revision INTEGER, head TEXT, ref TEXT, content TEXT)")
                db.execute("INSERT INTO runs VALUES (?,?)", ("run", json.dumps(run)))
                db.execute("INSERT INTO plan_snapshots VALUES (?,?,?,?,?)", ("run", 1, "head", ref, json.dumps(plan)))
                db.commit()
                states = []
                for action, args in [("report-question", ["q", json.dumps(details)]),
                                     ("retry-question", ["q", "3"]),
                                     ("resolve-question", ["q", "Yes"]),
                                     ("report-question", ["q", json.dumps(dict(details, notification_limit=3))])]:
                    states.append(STATE["execute"](db, action, args, ctx))
                    db.commit()
                histories.append(states)
        self.assertEqual(histories[0], histories[1])
        self.assertNotIn("generation", histories[0][0]["open_questions"][0])
        self.assertNotEqual(histories[0][1]["open_questions"][0]["generation"],
                            histories[0][3]["open_questions"][0]["generation"])

    def test_concurrent_report_resolve_and_retry_preserve_other_questions(self):
        # Given separate existing questions, concurrent writers share the SQLite lock.
        plan = {"repository": "/repo", "base": "base", "goal": "refunds", "constraints": [],
                "acceptance": ["done"], "tasks": [
                    {"id": card, "outcome": card, "allowed_paths": [card], "depends_on": deps,
                     "checks": [{"command": "check", "expected": "pass"}]}
                    for card, deps in [("A", []), ("B", ["A"]), ("C", [])]]}
        ref = STATE["snapshot_reference"]("run", 1, "head", plan)
        q1 = dict(self.question("first"), id="old")
        q2 = dict(self.question("second"), id="retry")
        run = {"id": "run", "root": "/repo", "base": "base", "head": "head", "state": "IMPLEMENTING",
               "workflow_version": 1, "snapshot_version": 1, "plan_revision": 1, "active_plan_ref": ref,
               "plan_ref": ref, "reviewed_plan_ref": ref, "claims": [], "workers": [], "implemented": False,
               "blocks": [], "corrections": [], "receipts": [], "open_questions": [q1, q2]}
        with self.connect() as db:
            db.execute("UPDATE runs SET payload=? WHERE id=?", (json.dumps(run), "run"))
            db.execute("CREATE TABLE events (id TEXT, payload TEXT NOT NULL)")
            db.execute("CREATE TABLE plan_snapshots (id TEXT, revision INTEGER, head TEXT, ref TEXT, content TEXT)")
            db.execute("INSERT INTO plan_snapshots VALUES (?,?,?,?,?)", ("run", 1, "head", ref, json.dumps(plan)))
        ctx = {"id": "run", "root": "/repo", "head": "head", "head_tree": "tree", "staged_tree": "tree"}
        details = {"question": "New?", "consequence": "A waits", "recommendation": "Yes", "attempt": "1",
                   "output": "saved", "affected_ids": ["A"], "notification_limit": 3}
        barrier = threading.Barrier(3)
        errors = []
        def writer(action):
            try:
                with self.connect() as db:
                    barrier.wait()
                    if action == "retry":
                        STATE["notify_question"](db, "run", "retry", 3)
                    else:
                        args = ["old", "Yes"] if action == "resolve-question" else ["new", json.dumps(details)]
                        STATE["execute"](db, action, args, ctx)
                        db.commit()
            except Exception as error:
                errors.append(error)
        threads = [threading.Thread(target=writer, args=(action,))
                   for action in ("report-question", "resolve-question", "retry")]
        for thread in threads: thread.start()
        for thread in threads: thread.join()
        self.assertEqual([], errors)
        with self.connect() as db:
            self.assertEqual({"new", "retry"}, {q["id"] for q in STATE["saved_run"](db, "run")["open_questions"]})
            self.assertEqual("delivered", STATE["notification_status"](db, "second"))

    def test_uncertain_reservations_consume_limit_even_concurrently(self):
        # Given three concurrent reservations with a limit of three, a fourth is rejected after restart.
        errors = []
        def reserve():
            try:
                with self.connect() as db:
                    STATE["reserve_notification"](db, "run", "refund", 3)
            except Exception as error:
                errors.append(error)
        threads = [threading.Thread(target=reserve) for _ in range(3)]
        for thread in threads: thread.start()
        for thread in threads: thread.join()
        self.assertEqual([], errors)
        with self.connect() as db:
            with self.assertRaises(STATE["Rejected"]):
                STATE["reserve_notification"](db, "run", "refund", 3)
            db.rollback()
            self.assertEqual("uncertain", STATE["notification_status"](db, "first"))

    def test_late_failure_and_reused_id_leave_new_generation_untouched(self):
        # Given two in-flight attempts, resolve and reuse the public ID before completion.
        with self.connect() as db:
            old, generation, first, _ = STATE["reserve_notification"](db, "run", "refund", 3)
            _, _, second, _ = STATE["reserve_notification"](db, "run", "refund", 3)
            db.execute("UPDATE runs SET payload=? WHERE id=?", (json.dumps({"open_questions": [self.question("second")]}), "run"))
            db.commit()
            STATE["fake_receive"](db, generation, old)
            STATE["finish_notification"](db, generation, second, "delivered")
            STATE["finish_notification"](db, generation, first, "failed")
            self.assertEqual("delivered", STATE["notification_status"](db, "first"))
            self.assertEqual("delivered", STATE["notify_question"](db, "run", "refund", 3)["notification"])
            self.assertEqual(2, db.execute("SELECT COUNT(*) FROM fake_notifications").fetchone()[0])
            self.assertEqual("second", STATE["saved_run"](db, "run")["open_questions"][0]["generation"])

    def test_restart_after_receiver_effect_deduplicates(self):
        # Given a crash after the fake effect but before finalization, retry safely.
        with self.connect() as db:
            question, generation, _, _ = STATE["reserve_notification"](db, "run", "refund", 3)
            STATE["fake_receive"](db, generation, question)
        with self.connect() as db:
            self.assertEqual("delivered", STATE["notify_question"](db, "run", "refund", 3)["notification"])
            self.assertEqual(1, db.execute("SELECT COUNT(*) FROM fake_notifications").fetchone()[0])
            self.assertEqual(2, db.execute("SELECT COUNT(*) FROM notification_attempts").fetchone()[0])

    def test_legacy_question_is_migrated(self):
        # Given an E26 question without a generation, retry assigns one durably.
        with self.connect() as db:
            question = self.question()
            question.pop("generation")
            question.pop("notification_limit")
            db.execute("UPDATE runs SET payload=? WHERE id=?", (json.dumps({"open_questions": [question]}), "run"))
            db.commit()
            result = STATE["notify_question"](db, "run", "refund", 3)
            self.assertEqual("delivered", result["notification"])
            self.assertEqual(result["generation"], STATE["saved_run"](db, "run")["open_questions"][0]["generation"])
