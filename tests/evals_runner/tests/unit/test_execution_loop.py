"""Exercise the local loop through saved state and bounded fake subprocesses."""
import json
import os
import runpy
import sqlite3
import sys
import subprocess
import tempfile
import unittest
from unittest import mock
from pathlib import Path

from infrastructure.legacy_runtime import verified_file


ROOT = Path(__file__).resolve().parents[4]
LOOP_SCRIPT = verified_file("skills/deliver-task/loop.py")
with mock.patch.object(sys, "dont_write_bytecode", True):
    LOOP = runpy.run_path(str(LOOP_SCRIPT))
state = LOOP["state"]
drain = LOOP["drain"]
answer_question = LOOP["answer_question"]
STUB = ROOT / "tests/evals_runner/tests/fixtures/execution_loop_stub.py"


class FakeGit:
    """Use disposable real Git repositories with local fake actors."""
    @staticmethod
    def isolated_environment():
        env = {key: value for key, value in os.environ.items()
               if not key.upper().startswith("GIT_")}
        env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
                   GIT_CONFIG_SYSTEM=os.devnull, GIT_ATTR_NOSYSTEM="1")
        return env

    def __init__(self, path):
        self.path = Path(path)
        self.env = self.isolated_environment()
        self.repo = self.path / "repo"
        self.repo.mkdir()
        template = self.path / "empty-template"
        template.mkdir()
        self.git("init", "-q", "--template", str(template))
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.test")
        (self.repo / "base").write_text("base\n")
        self.git("add", "base")
        self.git("commit", "-qm", "base")
        self.head = self.git("rev-parse", "HEAD")
        self.tree = self.git("rev-parse", "HEAD^{tree}")
        self.checked = []
        self.reviews = []
        self.worker = None

    def git(self, *args, cwd=None):
        return subprocess.run(["git", *args], cwd=cwd or self.repo, check=True,
                              capture_output=True, text=True, env=self.env).stdout.strip()

    def context(self):
        head = self.git("rev-parse", "HEAD")
        tree = self.git("rev-parse", "HEAD^{tree}")
        staged = self.git("write-tree")
        ctx = dict(id="run", root=str(self.repo), head=head, head_tree=tree, staged_tree=staged,
                   parents="-", plan_blob="-", path_ok="yes")
        if self.worker:
            ctx.update(worker_head=self.git("rev-parse", "HEAD", cwd=self.worker),
                       worker_base=self.git("rev-parse", "HEAD^{tree}", cwd=self.worker),
                       worker_tree=self.git("write-tree", cwd=self.worker), merged_tree=staged)
        return ctx

    def assignment(self, card, generation):
        path = self.path / ("worker-" + card["id"] + "-" + str(generation))
        return path.name, path

    def register(self, name, card, path):
        self.git("worktree", "add", "-qb", name, str(path))
        self.worker = path
        return self.context()

    def check(self, card, result):
        if self.git("diff", "--name-only") or self.git("ls-files", "--others", "--exclude-standard"):
            raise ValueError("Integration worktree changed; inspect before checks")
        self.git("reset", "--hard", "-q", "HEAD")
        self.git("add", "-A", cwd=self.worker)
        patch = subprocess.run(["git", "diff", "--cached", "--binary"], cwd=self.worker,
                               check=True, capture_output=True, env=self.env).stdout
        subprocess.run(["git", "apply", "--index"], cwd=self.repo, input=patch, check=True, env=self.env)
        self.checked.append(card["id"])
        return self.context(), "local fake checks pass"

    def abandon(self, expected_tree):
        if (self.git("write-tree") != expected_tree or self.git("diff", "--name-only")
                or self.git("ls-files", "--others", "--exclude-standard")):
            raise ValueError("Integration worktree changed")
        self.git("reset", "--hard", "-q", "HEAD")
        self.worker = None
        return self.context()

    def review(self, card, result):
        self.reviews.append(card["id"])
        return "independent-fake-reviewer", result["result"]["evidence"]

    def record(self, card):
        parent = self.git("rev-parse", "HEAD")
        self.git("commit", "-qm", "integrate " + card["id"])
        ctx = dict(self.context(), parents=parent)
        self.worker = None
        return ctx


def initialize(db, git, paths=None, *, private_fields=False):
    paths = paths or {card: ["result-" + card] for card in ("A", "B", "C")}
    plan = {"repository": str(git.repo), "base": git.head, "goal": "refunds", "constraints": [],
            "acceptance": ["done"], "tasks": [
                {"id": card, "outcome": card, "allowed_paths": paths[card], "depends_on": deps,
                 "checks": [{"command": "check", "expected": "pass"}]}
                for card, deps in [("A", []), ("B", ["A"]), ("C", [])]]}
    if private_fields:
        plan["constraints"] = ["Keep the ledger private"]
        plan["tasks"][0]["private_log"] = "secret card log"
        plan["tasks"][1]["private_log"] = "secret sibling log"
    ref = state.snapshot_reference("run", 1, git.head, plan)
    run = {"id": "run", "root": str(git.repo), "base": git.head, "head": git.head, "tree": git.tree,
           "state": "IMPLEMENTING", "workflow_version": 1, "snapshot_version": 1,
           "plan_revision": 1, "active_plan_ref": ref, "plan_ref": ref,
           "reviewed_plan_ref": ref, "claims": [], "workers": [], "implemented": False,
           "blocks": [], "corrections": [], "receipts": []}
    db.execute("CREATE TABLE runs (id TEXT PRIMARY KEY, payload TEXT NOT NULL)")
    db.execute("CREATE TABLE events (id TEXT, payload TEXT NOT NULL)")
    db.execute("CREATE TABLE plan_snapshots (id TEXT, revision INTEGER, head TEXT, ref TEXT, content TEXT)")
    db.execute("INSERT INTO runs VALUES (?,?)", ("run", json.dumps(run)))
    db.execute("INSERT INTO plan_snapshots VALUES (?,?,?,?,?)", ("run", 1, git.head, ref, json.dumps(plan)))
    db.commit()
    return ref


class ExecutionLoop(unittest.TestCase):
    def test_one_start_drains_independent_card_then_waits(self):
        # Given an approved plan and a real SQLite state with A, B and C.
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            ref = initialize(db, git)
            # When fake subprocesses run within explicit limits.
            result = drain(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                           timeout_seconds=1, max_output_bytes=4096, max_actions=10, notification_limit=2, max_corrections=1)
            # Then A's question is durable and C has checked independent review and receipt.
            run = state.saved_run(db, "run")
            self.assertEqual(["A"], run["open_questions"][0]["affected_ids"])
            self.assertEqual(["C"], state.completed_cards(db, run, ref))
            self.assertEqual(["C"], git.checked)
            self.assertEqual(["C"], git.reviews)
            self.assertEqual([], run["claims"])
            self.assertEqual([("A", "implementer"), ("C", "implementer"), ("C", "reviewer")],
                             db.execute("SELECT card, role FROM loop_attempts ORDER BY rowid").fetchall())
            self.assertEqual("delivered", state.notification_status(db, run["open_questions"][0]["generation"]))
            self.assertEqual({"status": "wait", "reason": "no ready work", "sessions_started": 3,
                              "active_sessions": 0}, result)
            db.close()

    def test_sessions_receive_projected_card_and_review_evidence(self):
        # Given private card fields, a resolved decision and a dependent task.
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            ref = initialize(db, git, private_fields=True)
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                        notification_limit=2, max_corrections=1)
            requests = []
            execute = drain.__globals__["execution"].execute_stub

            def capture(**kwargs):
                requests.append(kwargs)
                return execute(**kwargs)

            # When the loop runs the blocked task, resolves it and completes its dependent.
            with mock.patch.object(drain.__globals__["execution"], "execute_stub", side_effect=capture):
                drain(**args)
                answer_question(db=db, ident="run", driver=git, question_id="refund", generation=1,
                                answer="Refund approved", disposition="clarification")
                drain(**args)

            # Then both roles receive only the projection, with their relevant evidence.
            for request in requests:
                self.assertEqual(ref, request["card"]["ref"])
                self.assertEqual(["Keep the ledger private"], request["card"]["constraints"])
                self.assertNotIn("secret", json.dumps({"card": request["card"], "inputs": request["required_inputs"]}))
                self.assertNotIn("private_log", request["card"])
            review_a = next(r for r in requests if r["card"]["id"] == "A" and r["role"] == "reviewer")
            review_b = next(r for r in requests if r["card"]["id"] == "B" and r["role"] == "reviewer")
            self.assertEqual("Refund approved", review_a["required_inputs"]["decisions"][0]["answer"])
            self.assertEqual("A", review_b["required_inputs"]["predecessors"][0]["card"])
            for request in (review_a, review_b):
                self.assertTrue(request["required_inputs"]["tree"])
                self.assertEqual("local fake checks pass", request["required_inputs"]["check"])
            db.close()

    def test_reporter_waits_even_when_actor_names_only_another_card(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            initialize(db, git)
            original = LOOP["execution"].execute_stub
            def actor(**kwargs):
                result = original(**kwargs)
                if kwargs["card"]["id"] == "A" and result["outcome"] == "blocker":
                    result["result"]["affected_ids"] = ["C"]
                return result
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                        notification_limit=2, max_corrections=1)
            with mock.patch.object(LOOP["execution"], "execute_stub", side_effect=actor):
                self.assertEqual("wait", drain(**args)["status"])
                self.assertEqual(0, drain(**args)["sessions_started"])
            self.assertEqual({"A", "C"}, set(state.saved_run(db, "run")["open_questions"][0]["affected_ids"]))
            self.assertEqual(1, db.execute("SELECT COUNT(*) FROM loop_attempts WHERE card='A'").fetchone()[0])
            db.close()

    def test_notification_storage_failure_preserves_question_and_independent_work(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            ref = initialize(db, git)
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                        notification_limit=2, max_corrections=1)
            with mock.patch.object(state, "notify_question", side_effect=sqlite3.OperationalError("busy")):
                self.assertEqual("wait", drain(**args)["status"])
            run = state.saved_run(db, "run")
            self.assertEqual(["C"], state.completed_cards(db, run, ref))
            self.assertEqual([], run["claims"])
            self.assertEqual(0, drain(**args)["sessions_started"])
            self.assertEqual("delivered", state.notification_status(db, run["open_questions"][0]["generation"]))
            db.close()

    def test_limit_before_review_is_not_reported_as_uncertain(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            initialize(db, git)
            def actor(**kwargs):
                Path(kwargs["working_directory"], "result-A").write_text("saved\n")
                return {"outcome": "diff", "result": {"evidence": "fake"}, "active_sessions": 0}
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=1,
                        notification_limit=2, max_corrections=1)
            with mock.patch.object(LOOP["execution"], "execute_stub", side_effect=actor):
                result = drain(**args)
            self.assertEqual("session limit", result["reason"])
            self.assertEqual("CHECKED", state.saved_run(db, "run")["state"])
            self.assertEqual(1, db.execute("SELECT COUNT(*) FROM loop_attempts").fetchone()[0])
            db.close()

    def test_unobserved_process_group_stops_before_processing_blocker(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            initialize(db, git)
            original = LOOP["execution"].execute_stub
            def actor(**kwargs):
                result = original(**kwargs)
                result["active_sessions"] = None
                return result
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                        notification_limit=2, max_corrections=1)
            with mock.patch.object(LOOP["execution"], "execute_stub", side_effect=actor):
                result = drain(**args)
            self.assertEqual("inspect actor process group", result["reason"])
            self.assertIsNone(result["active_sessions"])
            self.assertEqual(1, result["sessions_started"])
            self.assertEqual([], state.saved_run(db, "run").get("open_questions", []))
            db.close()

    def test_notification_reservation_and_finalization_errors_recover_without_duplicates(self):
        for operation in ("reserve_notification", "finish_notification"):
            with self.subTest(operation=operation), tempfile.TemporaryDirectory() as work:
                db = sqlite3.connect(str(Path(work) / "run.sqlite"))
                git = FakeGit(work)
                ref = initialize(db, git)
                def fail_once(*args, **kwargs):
                    raise sqlite3.OperationalError("injected database error")
                args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                            timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                            notification_limit=2, max_corrections=1)
                with mock.patch.object(state, operation, side_effect=fail_once):
                    self.assertEqual("wait", drain(**args)["status"])
                run = state.saved_run(db, "run")
                self.assertEqual(["C"], state.completed_cards(db, run, ref))
                self.assertEqual([], run["claims"])
                self.assertEqual(0, drain(**args)["sessions_started"])
                self.assertEqual("delivered", state.notification_status(db, run["open_questions"][0]["generation"]))
                self.assertEqual(1, db.execute("SELECT COUNT(*) FROM fake_notifications").fetchone()[0])
                db.close()

    def test_review_and_correction_blockers_preserve_worker_and_drain_independent_work(self):
        for blocked_role in ("reviewer", "correction"):
            with self.subTest(role=blocked_role), tempfile.TemporaryDirectory() as work:
                db = sqlite3.connect(str(Path(work) / "run.sqlite"))
                git = FakeGit(work)
                ref = initialize(db, git)
                original = LOOP["execution"].execute_stub
                answered = [False]
                observed_inputs = []
                def actor(**kwargs):
                    if kwargs["card"]["id"] != "A":
                        return original(**kwargs)
                    role = kwargs["role"]
                    inputs = kwargs["required_inputs"]
                    result = {"outcome": "diff", "result": {"evidence": "fake"}, "active_sessions": 0}
                    if answered[0]:
                        if role == "implementer":
                            observed_inputs.append(inputs)
                            Path(kwargs["working_directory"], "result-A").write_text("finished\n")
                        else:
                            result.update(outcome="review", result={"evidence": "approved"})
                        return result
                    if role == "implementer" and "review" not in inputs:
                        Path(kwargs["working_directory"], "result-A").write_text("preserved\n")
                    elif role == "reviewer":
                        result.update(outcome="correction" if blocked_role == "correction" else "blocker",
                                      result={"finding": "fix"} if blocked_role == "correction" else blocker())
                    else:
                        result.update(outcome="blocker", result=blocker())
                    return result
                def blocker():
                    return {"id": "review-question", "question": "Policy?", "consequence": "A waits",
                            "recommendation": "Yes", "attempt": "review", "output": "saved",
                            "affected_ids": ["A"]}
                args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                            timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                            notification_limit=2, max_corrections=1)
                with mock.patch.object(LOOP["execution"], "execute_stub", side_effect=actor):
                    outcome = drain(**args)
                    self.assertEqual(0, drain(**args)["sessions_started"])
                    run = state.saved_run(db, "run")
                    self.assertEqual(["C"], state.completed_cards(db, run, ref))
                    answer_question(db=db, ident="run", driver=git, question_id="review-question",
                                    generation=1, answer="Yes", disposition="clarification")
                    answered[0] = True
                    drain(**args)
                run_after = state.saved_run(db, "run")
                self.assertEqual({"A", "B", "C"}, set(state.completed_cards(db, run_after, ref)))
                self.assertEqual("Yes", observed_inputs[0]["decisions"][0]["answer"])
                self.assertEqual("wait", outcome["status"])
                self.assertEqual([], run["claims"])
                self.assertEqual("IMPLEMENTING", run["state"])
                self.assertEqual("delivered", state.notification_status(db, run["open_questions"][0]["generation"]))
                self.assertEqual("preserved\n", (Path(work) / "worker-A-1" / "result-A").read_text())
                self.assertEqual(git.git("rev-parse", "HEAD^{tree}"), git.git("write-tree"))
                db.close()

    def test_blocker_result_survives_interruption_before_question_is_recorded(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            ref = initialize(db, git)
            original = state.execute
            def interrupted(db, action, *args, **kwargs):
                if action == "report-question":
                    raise RuntimeError("interrupted before report")
                return original(db, action, *args, **kwargs)
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                        notification_limit=2, max_corrections=1)
            with mock.patch.object(state, "execute", side_effect=interrupted):
                with self.assertRaises(RuntimeError):
                    drain(**args)
            self.assertEqual("wait", drain(**args)["status"])
            run = state.saved_run(db, "run")
            self.assertEqual(["C"], state.completed_cards(db, run, ref))
            self.assertEqual(1, len(run["open_questions"]))
            self.assertEqual(1, db.execute("SELECT COUNT(*) FROM loop_attempts WHERE card='A'").fetchone()[0])
            db.close()

    def test_exhausted_notification_limit_does_not_prevent_blocker_recovery_or_independent_work(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            ref = initialize(db, git)
            original_actor = LOOP["execution"].execute_stub
            original_notify = state.notify_question
            def actor(**kwargs):
                if kwargs["card"]["id"] != "A":
                    return original_actor(**kwargs)
                if kwargs["role"] == "implementer":
                    Path(kwargs["working_directory"], "result-A").write_text("saved\n")
                    return {"outcome": "diff", "result": {"evidence": "fake"}, "active_sessions": 0}
                return {"outcome": "blocker", "result": {"id": "q", "question": "Policy?",
                        "consequence": "wait", "recommendation": "yes", "attempt": "review",
                        "output": "saved", "affected_ids": ["A"]}, "active_sessions": 0}
            def failed_receiver(*_args):
                raise RuntimeError("delivery failed")
            def notify(*args, **kwargs):
                return original_notify(*args, **kwargs, receiver=failed_receiver)
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                        notification_limit=1, max_corrections=1)
            with mock.patch.object(LOOP["execution"], "execute_stub", side_effect=actor):
                with mock.patch.object(state, "notify_question", side_effect=notify):
                    with mock.patch.object(git, "abandon", side_effect=RuntimeError("interrupted")):
                        with self.assertRaises(RuntimeError):
                            drain(**args)
                self.assertEqual("wait", drain(**args)["status"])
                self.assertEqual("wait", drain(**args)["status"])
            run = state.saved_run(db, "run")
            self.assertEqual(["C"], state.completed_cards(db, run, ref))
            self.assertEqual([], run["claims"])
            self.assertEqual("failed", state.notification_status(db, run["open_questions"][0]["generation"]))
            self.assertEqual(1, db.execute("SELECT COUNT(*) FROM notification_attempts").fetchone()[0])
            self.assertEqual(0, db.execute("SELECT COUNT(*) FROM fake_notifications").fetchone()[0])
            db.close()

    def test_stale_marker_never_releases_new_claim_even_with_same_name_and_path(self):
        for card_id in ("A", "C"):
            with self.subTest(card=card_id), tempfile.TemporaryDirectory() as work:
                db = sqlite3.connect(str(Path(work) / "run.sqlite"))
                git = FakeGit(work)
                initialize(db, git)
                args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                            timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                            notification_limit=3, max_corrections=1)
                with mock.patch.object(state, "notify_question", side_effect=RuntimeError("interrupted")):
                    with self.assertRaises(RuntimeError):
                        drain(**args)
                old = state.saved_run(db, "run")["claims"][0]
                answer_question(db=db, ident="run", driver=git, question_id="refund", generation=1,
                                answer="Refund approved", disposition="clarification")
                with db:
                    state.execute(db, "release-claim", [old["name"], "Manual recovery"], git.context())
                path = old["path"] if card_id == "A" else str(Path(work) / "other-worker")
                with db:
                    state.execute(db, "claim", [old["name"], card_id, path], git.context())
                with db:
                    state.execute(db, "register-claim", [old["name"], card_id, path], git.context())
                replacement = state.saved_run(db, "run")["claims"][0]
                outcome = drain(**args)
                self.assertEqual("inspect blocked worker and integration tree", outcome["reason"])
                self.assertEqual(0, outcome["sessions_started"])
                self.assertEqual([replacement], state.saved_run(db, "run")["claims"])
                self.assertEqual(1, db.execute("SELECT COUNT(*) FROM loop_blockers").fetchone()[0])
                db.close()

    def test_original_claim_can_resume_cleanup_after_its_question_is_answered(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            ref = initialize(db, git)
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                        notification_limit=3, max_corrections=1)
            with mock.patch.object(state, "notify_question", side_effect=RuntimeError("interrupted")):
                with self.assertRaises(RuntimeError):
                    drain(**args)
            answer_question(db=db, ident="run", driver=git, question_id="refund", generation=1,
                            answer="Refund approved", disposition="clarification")
            result = drain(**args)
            self.assertEqual("final verification requires manual action", result["reason"])
            self.assertEqual({"A", "B", "C"}, set(state.completed_cards(db, state.saved_run(db, "run"), ref)))
            self.assertEqual(0, db.execute("SELECT COUNT(*) FROM loop_blockers").fetchone()[0])
            db.close()

    def test_reused_question_id_does_not_authorize_old_marker(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            initialize(db, git)
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                        notification_limit=3, max_corrections=1)
            with mock.patch.object(state, "notify_question", side_effect=RuntimeError("interrupted")):
                with self.assertRaises(RuntimeError):
                    drain(**args)
            claim = state.saved_run(db, "run")["claims"][0]
            answer_question(db=db, ident="run", driver=git, question_id="refund", generation=1,
                            answer="Refund approved", disposition="clarification")
            second = {"question": "A different policy?", "consequence": "Wait", "recommendation": "Yes",
                      "attempt": "second", "output": "saved", "affected_ids": ["A"], "notification_limit": 3}
            with db:
                state.execute(db, "report-question", ["refund", json.dumps(second)], git.context())
            outcome = drain(**args)
            self.assertEqual("inspect blocked worker and integration tree", outcome["reason"])
            self.assertEqual([claim], state.saved_run(db, "run")["claims"])
            self.assertEqual("A different policy?", state.saved_run(db, "run")["open_questions"][0]["question"])
            db.close()

    def test_legacy_unbound_marker_is_not_used_for_automatic_cleanup(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            initialize(db, git)
            with db:
                db.execute("CREATE TABLE loop_blockers (run_id TEXT, claim TEXT, question_id TEXT, PRIMARY KEY(run_id, claim))")
                db.execute("INSERT INTO loop_blockers VALUES (?,?,?)", ("run", "worker-A-1", "old"))
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                        notification_limit=3, max_corrections=1)
            outcome = drain(**args)
            self.assertEqual("inspect blocked worker and integration tree", outcome["reason"])
            self.assertEqual("A", state.saved_run(db, "run")["claims"][0]["card"])
            self.assertEqual([], state.saved_run(db, "run").get("open_questions", []))
            db.close()

    def test_unbound_interrupted_attempt_requires_manual_inspection(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            initialize(db, git)
            original = state.execute
            def interrupted(db, action, *args, **kwargs):
                if action == "report-question":
                    raise RuntimeError("interrupted")
                return original(db, action, *args, **kwargs)
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                        notification_limit=3, max_corrections=1)
            with mock.patch.object(state, "execute", side_effect=interrupted):
                with self.assertRaises(RuntimeError):
                    drain(**args)
            with db:
                db.execute("UPDATE loop_attempts SET claim_data=NULL, registration_rowid=NULL")
            claim = state.saved_run(db, "run")["claims"][0]
            result = drain(**args)
            self.assertEqual("inspect existing claim", result["reason"])
            self.assertEqual([claim], state.saved_run(db, "run")["claims"])
            self.assertEqual([], state.saved_run(db, "run").get("open_questions", []))
            db.close()

    def test_manual_worker_never_reuses_old_loop_blocker_attempt(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            ref = initialize(db, git)
            run = state.saved_run(db, "run")
            plan = state.load_snapshot(db, "run", ref)
            plan["tasks"] = [plan["tasks"][0]]
            new_ref = state.snapshot_reference("run", 1, git.head, plan)
            for key in ("active_plan_ref", "plan_ref", "reviewed_plan_ref"):
                run[key] = new_ref
            with db:
                db.execute("UPDATE runs SET payload=? WHERE id='run'", (json.dumps(run),))
                db.execute("UPDATE plan_snapshots SET ref=?, content=? WHERE id='run'", (new_ref, json.dumps(plan)))
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                        notification_limit=3, max_corrections=1)
            self.assertEqual("wait", drain(**args)["status"])
            answer_question(db=db, ident="run", driver=git, question_id="refund", generation=1,
                            answer="Refund approved", disposition="clarification")
            with db:
                state.execute(db, "worker", ["manual", str(Path(work) / "manual")], git.context())
            before = state.saved_run(db, "run")
            outcome = drain(**args)
            self.assertEqual("inspect existing claim", outcome["reason"])
            self.assertEqual(0, outcome["sessions_started"])
            self.assertEqual(before["claims"], state.saved_run(db, "run")["claims"])
            self.assertEqual([], state.saved_run(db, "run").get("open_questions", []))
            db.close()

    def test_recovering_marker_retries_notification_only_once_per_drain(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            initialize(db, git)
            original = state.notify_question
            def receiver(*_args):
                raise RuntimeError("receiver unavailable")
            def notify(*args, **kwargs):
                return original(*args, **kwargs, receiver=receiver)
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                        notification_limit=5, max_corrections=1)
            # Interrupt after the initial blocker and before its claim can be released.
            with mock.patch.object(state, "notify_question", side_effect=notify):
                original_execute = state.execute
                def interrupted(db, action, *args, **kwargs):
                    if action == "release-claim":
                        raise RuntimeError("interrupted")
                    return original_execute(db, action, *args, **kwargs)
                with mock.patch.object(state, "execute", side_effect=interrupted):
                    with self.assertRaises(RuntimeError):
                        drain(**args)
                self.assertEqual(1, db.execute("SELECT COUNT(*) FROM notification_attempts").fetchone()[0])
                self.assertEqual("wait", drain(**args)["status"])
                self.assertEqual(2, db.execute("SELECT COUNT(*) FROM notification_attempts").fetchone()[0])
            db.close()

    def test_resumed_loop_preserves_unstaged_changes_before_checks(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            initialize(db, git)
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=1,
                        notification_limit=3, max_corrections=1)
            self.assertEqual("session limit", drain(**args)["reason"])
            unexpected = git.repo / "base"
            unexpected.write_text("user changes\n")
            args["max_actions"] = 10
            result = drain(**args)
            self.assertEqual("inspect changed integration worktree or HEAD", result["reason"])
            self.assertEqual("user changes\n", unexpected.read_text())
            db.close()

    def test_loop_does_not_reset_unexpected_staged_changes(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            initialize(db, git)
            def actor(**kwargs):
                Path(kwargs["working_directory"], "result-A").write_text("worker\n")
                (git.repo / "unexpected").write_text("staged user data\n")
                git.git("add", "unexpected")
                return {"outcome": "diff", "result": {"evidence": "fake"}, "active_sessions": 0}
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                        notification_limit=3, max_corrections=1)
            with mock.patch.object(LOOP["execution"], "execute_stub", side_effect=actor):
                result = drain(**args)
            self.assertEqual("inspect changed integration worktree or HEAD", result["reason"])
            self.assertEqual("staged user data\n", (git.repo / "unexpected").read_text())
            self.assertEqual("unexpected", git.git("diff", "--cached", "--name-only"))
            db.close()

    def test_integration_drivers_preserve_unexpected_unstaged_files(self):
        for cls in (FakeGit, LOOP["DemoGit"]):
            for filename in ("unexpected", "base"):
                with self.subTest(driver=cls.__name__, file=filename), tempfile.TemporaryDirectory() as work:
                    git = cls(work)
                    unexpected = git.repo / filename
                    unexpected.write_text("user data\n")
                    with self.assertRaises(ValueError):
                        git.check({"id": "C"}, {})
                    self.assertEqual("user data\n", unexpected.read_text())

    def test_interrupted_blocker_cleanup_resumes_without_duplicate_question(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            ref = initialize(db, git)
            original = LOOP["execution"].execute_stub
            def actor(**kwargs):
                if kwargs["card"]["id"] != "A":
                    return original(**kwargs)
                if kwargs["role"] == "implementer":
                    Path(kwargs["working_directory"], "result-A").write_text("saved\n")
                    return {"outcome": "diff", "result": {"evidence": "fake"}, "active_sessions": 0}
                return {"outcome": "blocker", "result": {"id": "q", "question": "Policy?",
                        "consequence": "wait", "recommendation": "yes", "attempt": "review",
                        "output": "saved", "affected_ids": ["A"]}, "active_sessions": 0}
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                        notification_limit=2, max_corrections=1)
            with mock.patch.object(LOOP["execution"], "execute_stub", side_effect=actor):
                with mock.patch.object(git, "abandon", side_effect=RuntimeError("interrupted")):
                    with self.assertRaises(RuntimeError):
                        drain(**args)
                result = drain(**args)
            self.assertEqual("wait", result["status"])
            run = state.saved_run(db, "run")
            self.assertEqual(["C"], state.completed_cards(db, run, ref))
            self.assertEqual(1, len(run["open_questions"]))
            self.assertEqual(1, sum(e["action"] == "report-question" for e in state.history(db, "run")))
            self.assertEqual(1, db.execute("SELECT COUNT(*) FROM fake_notifications").fetchone()[0])
            db.close()

    def test_changed_requirement_runs_after_reviewed_revised_plan(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            ref = initialize(db, git)
            plan = state.load_snapshot(db, "run", ref)
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=1,
                        notification_limit=2, max_corrections=1)
            drain(**args)
            answer_question(db=db, ident="run", driver=git, question_id="refund", generation=1,
                            answer="Change refund rule", disposition="requirement-change")
            waiting = drain(**args)
            self.assertEqual("revised plan requires review and authorization", waiting["reason"])
            self.assertEqual(0, waiting["sessions_started"])
            plan["goal"] = "changed refund rule"
            with db:
                new_ref = state.execute(db, "save-plan", [], git.context(), plan_input=json.dumps(plan))
            self.assertEqual(0, drain(**args)["sessions_started"])
            with db:
                state.execute(db, "plan-review", [new_ref, "reviewer", "passed"], git.context())
            self.assertEqual(0, drain(**args)["sessions_started"])
            with db:
                state.execute(db, "approve", [new_ref, "user authorization"], git.context())
            self.assertEqual(1, drain(**args)["sessions_started"])
            db.close()

    def test_replan_failure_rolls_back_answer_and_can_retry(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            initialize(db, git)
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=1,
                        notification_limit=2, max_corrections=1)
            drain(**args)
            original = state.execute
            def fail_replan(db, action, *args, **kwargs):
                if action == "replan":
                    raise RuntimeError("injected failure")
                return original(db, action, *args, **kwargs)
            with mock.patch.object(state, "execute", side_effect=fail_replan):
                with self.assertRaises(RuntimeError):
                    answer_question(db=db, ident="run", driver=git, question_id="refund", generation=1,
                                    answer="Change rule", disposition="requirement-change")
            self.assertEqual("IMPLEMENTING", state.saved_run(db, "run")["state"])
            self.assertEqual("refund", state.saved_run(db, "run")["open_questions"][0]["id"])
            answer_question(db=db, ident="run", driver=git, question_id="refund", generation=1,
                            answer="Change rule", disposition="requirement-change")
            self.assertEqual("PLANNING", state.saved_run(db, "run")["state"])
            db.close()

    def test_reused_question_id_has_distinct_decision_generations(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            initialize(db, git)
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=1,
                        notification_limit=2, max_corrections=1)
            drain(**args)
            answer_question(db=db, ident="run", driver=git, question_id="refund", generation=1,
                            answer="Refund approved", disposition="clarification")
            details = {"question": "Another question?", "consequence": "A waits", "recommendation": "Yes",
                       "attempt": "A-2", "output": "saved", "affected_ids": ["A"]}
            with db:
                state.execute(db, "report-question", ["refund", json.dumps(details)], git.context())
            # A retry for the old generation must not resolve the new question.
            answer_question(db=db, ident="run", driver=git, question_id="refund", generation=1,
                            answer="Refund approved", disposition="clarification")
            self.assertEqual("Another question?", state.saved_run(db, "run")["open_questions"][0]["question"])
            answer_question(db=db, ident="run", driver=git, question_id="refund", generation=2,
                            answer="Second clarification", disposition="clarification")
            self.assertEqual(2, db.execute("SELECT COUNT(DISTINCT generation) FROM loop_decisions").fetchone()[0])
            self.assertEqual(1, drain(**args)["sessions_started"])
            result = json.loads(db.execute("SELECT result FROM loop_attempts WHERE card='A' AND generation=2 AND role='implementer'").fetchone()[0])
            self.assertEqual(["Refund approved", "Second clarification"],
                             [d["answer"] for d in result["result"]["inputs"]["decisions"]])
            db.close()

    def test_foreign_driver_is_rejected_before_answers_or_work(self):
        for field in ("id", "root"):
            with self.subTest(field=field), tempfile.TemporaryDirectory() as work:
                db = sqlite3.connect(str(Path(work) / "run.sqlite"))
                git = FakeGit(work)
                initialize(db, git)
                args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                            timeout_seconds=1, max_output_bytes=4096, max_actions=1,
                            notification_limit=2, max_corrections=1)
                drain(**args)
                before = list(db.iterdump())
                original = git.context()
                with mock.patch.object(git, "context", return_value=dict(original, **{field: "foreign"})):
                    with self.assertRaises(ValueError):
                        answer_question(db=db, ident="run", driver=git, question_id="refund", generation=1,
                                        answer="Refund approved", disposition="clarification")
                    self.assertEqual("stopped", drain(**args)["status"])
                self.assertEqual(before, list(db.iterdump()))
                db.close()

    def test_waiting_without_answer_does_not_restart_affected_work(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            initialize(db, git)
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                        notification_limit=2, max_corrections=1)
            drain(**args)
            self.assertEqual(0, drain(**args)["sessions_started"])
            self.assertEqual(1, db.execute("SELECT COUNT(*) FROM loop_attempts WHERE card='A'").fetchone()[0])
            db.close()

    def test_unclassified_answer_stops_before_new_work(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            initialize(db, git)
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                        notification_limit=2, max_corrections=1)
            drain(**args)
            with db:
                state.execute(db, "resolve-question", ["refund", "Changed rule"], git.context())
            result = drain(**args)
            self.assertEqual("decision requires classification or revised plan inspection", result["reason"])
            self.assertEqual(0, result["sessions_started"])
            db.close()

    def test_unknown_actor_result_preserves_claim_and_does_not_restart(self):
        # Given an actor that fails after its reservation is recorded.
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            initialize(db, git)
            args = dict(db=db, ident="run", driver=git,
                        client=[sys.executable, str(ROOT / "tests/evals_runner/tests/fixtures/execution_stub.py"), "crash"],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=5, notification_limit=2, max_corrections=1)
            # When the loop stops and is started again.
            first = drain(**args)
            second = drain(**args)
            # Then the reservation and claim survive and no second actor is launched.
            self.assertEqual("implementation outcome uncertain", first["reason"])
            self.assertEqual(0, second["sessions_started"])
            self.assertEqual(1, db.execute("SELECT COUNT(*) FROM loop_attempts").fetchone()[0])
            self.assertEqual("A", state.saved_run(db, "run")["claims"][0]["card"])
            db.close()

    def test_invalid_limits_are_rejected_before_claim(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            initialize(db, git)
            with self.assertRaises(ValueError):
                drain(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                      timeout_seconds=0, max_output_bytes=4096, max_actions=1, notification_limit=1, max_corrections=1)
            self.assertEqual([], state.saved_run(db, "run")["claims"])
            db.close()

    def test_staged_change_during_review_is_preserved_before_correction(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            initialize(db, git)
            def actor(**kwargs):
                if kwargs["role"] == "implementer":
                    Path(kwargs["working_directory"], "result-A").write_text("worker\n")
                    return {"outcome": "diff", "result": {"evidence": "fake"}, "active_sessions": 0}
                (git.repo / "unexpected").write_text("staged user data\n")
                git.git("add", "unexpected")
                return {"outcome": "correction", "result": {"finding": "fix"}, "active_sessions": 0}
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                        notification_limit=3, max_corrections=1)
            with mock.patch.object(LOOP["execution"], "execute_stub", side_effect=actor):
                result = drain(**args)
            self.assertEqual("inspect changed integration worktree or HEAD", result["reason"])
            self.assertEqual(2, result["sessions_started"])
            self.assertEqual("CHECKED", state.saved_run(db, "run")["state"])
            self.assertNotIn("fix", [event["action"] for event in state.history(db, "run")])
            self.assertEqual("staged user data\n", (git.repo / "unexpected").read_text())
            self.assertIn("unexpected", git.git("diff", "--cached", "--name-only").splitlines())
            db.close()

    def test_review_correction_is_bounded_and_reviewed_again(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            ref = initialize(db, git)
            result = drain(db=db, ident="run", driver=git,
                           client=[sys.executable, str(STUB), "correction"],
                           timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                           notification_limit=2, max_corrections=1)
            run = state.saved_run(db, "run")
            self.assertEqual("wait", result["status"])
            self.assertEqual(["C"], state.completed_cards(db, run, ref))
            self.assertEqual(["C", "C"], git.checked)
            self.assertEqual("corrected output\n", (git.repo / "result-C").read_text())
            self.assertEqual("result-C", git.git("diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"))
            actions = [json.loads(row[0])["action"] for row in db.execute("SELECT payload FROM events")]
            self.assertEqual(1, actions.count("fix"))
            self.assertEqual(2, actions.count("check"))
            self.assertEqual(1, actions.count("review"))
            db.close()

    def test_new_generation_can_resume_after_answer_without_repeating_c(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            ref = initialize(db, git)
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                        notification_limit=2, max_corrections=1)
            drain(**args)
            answer_question(db=db, ident="run", driver=git, question_id="refund", generation=1,
                            answer="Refund approved", disposition="clarification")
            drain(**args)
            answer_question(db=db, ident="run", driver=git, question_id="refund", generation=1,
                            answer="Refund approved", disposition="clarification")
            self.assertEqual(0, drain(**args)["sessions_started"])
            self.assertEqual(0, drain(**args)["sessions_started"])
            run = state.saved_run(db, "run")
            self.assertEqual({"A", "B", "C"}, set(state.completed_cards(db, run, ref)))
            for receipt in run["receipts"]:
                self.assertEqual("result-" + receipt["card"], git.git("diff-tree", "--no-commit-id", "--name-only", "-r", receipt["commit"]))
            self.assertEqual(1, git.checked.count("C"))
            actor_result = json.loads(db.execute("SELECT result FROM loop_attempts WHERE card='B' AND role='implementer'").fetchone()[0])
            predecessor = actor_result["result"]["inputs"]["predecessors"][0]
            self.assertEqual(next(receipt for receipt in run["receipts"] if receipt["card"] == "A"), predecessor)
            self.assertEqual([(1,), (2,)], db.execute("SELECT generation FROM loop_attempts WHERE card='A' AND role='implementer' ORDER BY generation").fetchall())
            db.close()

    def test_demo_entry_point_uses_disposable_local_actors(self):
        # The frozen demo launches a fresh Python process for each fake actor.
        env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
        result = subprocess.run([sys.executable, "-B", str(LOOP_SCRIPT),
                                 "--timeout-seconds", "2", "--max-output-bytes", "4096",
                                 "--max-actions", "10", "--notification-limit", "2",
                                 "--max-corrections", "1"], env=env, check=True, capture_output=True, text=True)
        summary = json.loads(result.stdout)
        self.assertEqual("wait", summary["status"])
        self.assertEqual(["C"], summary["recorded"])
        self.assertEqual(["Refund policy?"], summary["questions"])
        self.assertEqual(0, summary["active_sessions"])

    def test_demo_ignores_inherited_git_environment(self):
        # Given another repository with staged and unstaged work and a separate index.
        with tempfile.TemporaryDirectory() as work:
            foreign = FakeGit(work)
            tracked = foreign.repo / "base"
            tracked.write_text("staged work\n")
            foreign.git("add", "base")
            tracked.write_text("unstaged work\n")
            alternate_index = Path(work) / "alternate-index"
            alternate_index.write_bytes((foreign.repo / ".git/index").read_bytes())
            files = [tracked, foreign.repo / ".git/index", foreign.repo / ".git/config", alternate_index]
            before = {path: path.read_bytes() for path in files}
            head = foreign.git("rev-parse", "HEAD")
            env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1", GIT_DIR=str(foreign.repo / ".git"),
                       GIT_WORK_TREE=str(foreign.repo), GIT_INDEX_FILE=str(alternate_index),
                       GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="core.bare", GIT_CONFIG_VALUE_0="true",
                       GIT_OBJECT_DIRECTORY=str(foreign.repo / ".git/objects"),
                       GIT_COMMON_DIR=str(foreign.repo / ".git"))
            # When the complete demo runs under that inherited environment.
            result = subprocess.run([sys.executable, "-B", str(LOOP_SCRIPT),
                                     "--timeout-seconds", "2", "--max-output-bytes", "4096",
                                     "--max-actions", "10", "--notification-limit", "2",
                                     "--max-corrections", "1"], env=env, check=True,
                                    capture_output=True, text=True)
            # Then it completes its own work without changing the foreign repository.
            self.assertEqual(["C"], json.loads(result.stdout)["recorded"])
            self.assertEqual(head, foreign.git("rev-parse", "HEAD"))
            self.assertEqual(before, {path: path.read_bytes() for path in files})

    @unittest.skipIf(os.environ.get("EXECUTION_ISOLATION_NESTED") == "1", "avoid recursive suite")
    def test_execution_suite_preserves_foreign_repository(self):
        # Given another repository with staged and unstaged changes.
        with tempfile.TemporaryDirectory() as work:
            foreign = FakeGit(work)
            tracked = foreign.repo / "base"
            tracked.write_text("staged work\n")
            foreign.git("add", "base")
            tracked.write_text("unstaged work\n")
            alternate_index = Path(work) / "alternate-index"
            alternate_index.write_bytes((foreign.repo / ".git/index").read_bytes())
            files = [tracked, foreign.repo / ".git/index", foreign.repo / ".git/config", alternate_index]
            before = {path: path.read_bytes() for path in files}
            head = foreign.git("rev-parse", "HEAD")
            env = dict(os.environ, GIT_DIR=str(foreign.repo / ".git"),
                       GIT_WORK_TREE=str(foreign.repo), GIT_INDEX_FILE=str(alternate_index),
                       GIT_COMMON_DIR=str(foreign.repo / ".git"),
                       GIT_OBJECT_DIRECTORY=str(foreign.repo / ".git/objects"),
                       GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="core.bare", GIT_CONFIG_VALUE_0="true",
                       EXECUTION_ISOLATION_NESTED="1")
            # When the complete execution suite inherits the foreign repository settings.
            result = subprocess.run([sys.executable, "-m", "unittest", "discover", "-s",
                                     "tests/evals_runner", "-p", "test_execution*.py"],
                                    cwd=ROOT, env=env, capture_output=True, text=True)
            # Then the suite passes and all foreign state remains unchanged.
            self.assertEqual(0, result.returncode, result.stderr)
            self.assertIn("Ran ", result.stderr)
            self.assertEqual(head, foreign.git("rev-parse", "HEAD"))
            self.assertEqual(before, {path: path.read_bytes() for path in files})

    def test_incompatible_answer_does_not_authorize_refund_or_dependent_card(self):
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            ref = initialize(db, git)
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                        notification_limit=2, max_corrections=1)
            drain(**args)
            answer_question(db=db, ident="run", driver=git, question_id="refund", generation=1,
                            answer="Do not refund", disposition="requirement-change")
            result = drain(**args)
            run = state.saved_run(db, "run")
            self.assertEqual("stopped", result["status"])
            self.assertEqual("PLANNING", run["state"])
            self.assertEqual(["C"], state.completed_cards(db, run, ref))
            self.assertEqual(1, git.checked.count("C"))
            self.assertEqual(0, db.execute("SELECT COUNT(*) FROM loop_attempts WHERE card='B'").fetchone()[0])
            db.close()

    def test_refund_correction_keeps_resolved_decision_and_review(self):
        # Given A's question was answered after independent C completed.
        with tempfile.TemporaryDirectory() as work:
            db = sqlite3.connect(str(Path(work) / "run.sqlite"))
            git = FakeGit(work)
            ref = initialize(db, git)
            args = dict(db=db, ident="run", driver=git, client=[sys.executable, str(STUB)],
                        timeout_seconds=1, max_output_bytes=4096, max_actions=10,
                        notification_limit=2, max_corrections=1)
            drain(**args)
            answer_question(db=db, ident="run", driver=git, question_id="refund", generation=1,
                            answer="Refund approved", disposition="clarification")
            # When the next A review requests a correction.
            args["client"] = [sys.executable, str(STUB), "correction"]
            drain(**args)
            # Then the correction receives the decision, recoverable output, and review.
            observation = json.loads(db.execute("SELECT result FROM loop_attempts WHERE card='A' AND generation=2 AND role='implementer-1'").fetchone()[0])
            inputs = observation["result"]["inputs"]
            self.assertEqual([{"id": "refund", "question": "Refund policy?", "answer": "Refund approved",
                               "output": "preserved A output", "attempt": "A-1"}], inputs["decisions"])
            self.assertEqual([], inputs["predecessors"])
            self.assertEqual({"finding": "revise the local output"}, inputs["review"])
            self.assertEqual({"A", "B", "C"}, set(state.completed_cards(db, state.saved_run(db, "run"), ref)))
            self.assertEqual(1, git.checked.count("C"))
            db.close()
