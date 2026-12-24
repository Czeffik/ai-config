"""Persist independent execution questions through a SQLite restart."""

import json
import os
import runpy
import sqlite3
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


STATE = runpy.run_path(str(Path(__file__).resolve().parents[4] / "skills/deliver-task/state.py"))


class ExecutionQuestions(unittest.TestCase):
    def test_assignment_rechecks_blocks_and_questions(self):
        # Given a claim made before an ancestor is blocked, or a legacy single-card assignment.
        for action in ("worker", "register-claim"):
            for block_kind in ("block", "question"):
                with self.subTest(action=action, block_kind=block_kind):
                    cards = [("A", [])] if action == "worker" else [("A", []), ("B", ["A"])]
                    plan = {"repository": "/repo", "base": "base", "goal": "goal", "constraints": [],
                            "acceptance": ["done"], "tasks": [
                                {"id": card, "outcome": card, "allowed_paths": [card], "depends_on": deps,
                                 "checks": [{"command": "check", "expected": "pass"}]}
                                for card, deps in cards]}
                    ref = STATE["snapshot_reference"]("run", 1, "head", plan)
                    target = cards[-1][0]
                    claim = {"name": "worker", "card": target, "path": "/worker", "head": "head",
                             "ref": ref, "registered": False}
                    run = {"id": "run", "root": "/repo", "base": "base", "head": "head",
                           "state": "IMPLEMENTING", "workflow_version": 1, "snapshot_version": 1,
                           "plan_revision": 1, "active_plan_ref": ref, "plan_ref": ref,
                           "reviewed_plan_ref": ref, "claims": [claim] if action == "register-claim" else [],
                           "workers": [], "implemented": False, "blocks": ["A"] if block_kind == "block" else [],
                           "open_questions": [{"affected_ids": ["A"]}] if block_kind == "question" else [],
                           "corrections": [], "receipts": []}
                    ctx = {"id": "run", "root": "/repo", "head": "head", "head_tree": "tree", "staged_tree": "tree"}
                    db = sqlite3.connect(":memory:")
                    db.execute("CREATE TABLE runs (id TEXT PRIMARY KEY, payload TEXT NOT NULL)")
                    db.execute("CREATE TABLE events (id TEXT, payload TEXT NOT NULL)")
                    db.execute("CREATE TABLE plan_snapshots (id TEXT, revision INTEGER, head TEXT, ref TEXT, content TEXT)")
                    db.execute("INSERT INTO runs VALUES (?,?)", ("run", json.dumps(run)))
                    db.execute("INSERT INTO plan_snapshots VALUES (?,?,?,?,?)", ("run", 1, "head", ref, json.dumps(plan)))
                    db.commit()
                    args = ["worker", "/worker"] if action == "worker" else ["worker", target, "/worker"]
                    # When assignment is attempted, then it is rejected without changing state or history.
                    with self.assertRaisesRegex(STATE["Rejected"], "Resolve task blocks"):
                        STATE["execute"](db, action, args, ctx)
                    self.assertEqual(run, STATE["saved_run"](db, "run"))
                    self.assertEqual([], list(db.execute("SELECT payload FROM events")))
                    db.close()

    def test_questions_pause_only_affected_branches_and_survive_restart(self):
        # Given an approved plan with A -> B and independent C.
        with tempfile.TemporaryDirectory() as directory:
            path = str(Path(directory) / "run.sqlite")
            plan = {"repository": "/repo", "base": "base", "goal": "refunds", "constraints": [],
                    "acceptance": ["done"], "tasks": [
                        {"id": card, "outcome": card, "allowed_paths": [card], "depends_on": deps,
                         "checks": [{"command": "check", "expected": "pass"}]}
                        for card, deps in [("A", []), ("B", ["A"]), ("C", [])]]}
            ref = STATE["snapshot_reference"]("run", 1, "head", plan)
            run = {"id": "run", "root": "/repo", "base": "base", "head": "head",
                   "state": "IMPLEMENTING", "workflow_version": 1, "snapshot_version": 1,
                   "plan_revision": 1, "active_plan_ref": ref, "plan_ref": ref,
                   "reviewed_plan_ref": ref, "claims": [], "workers": [], "implemented": False,
                   "blocks": [], "corrections": [], "receipts": []}
            ctx = {"id": "run", "root": "/repo", "head": "head", "head_tree": "tree", "staged_tree": "tree"}
            db = sqlite3.connect(path)
            db.execute("CREATE TABLE runs (id TEXT PRIMARY KEY, payload TEXT NOT NULL)")
            db.execute("CREATE TABLE events (id TEXT, payload TEXT NOT NULL)")
            db.execute("CREATE TABLE plan_snapshots (id TEXT, revision INTEGER, head TEXT, ref TEXT, content TEXT)")
            db.execute("INSERT INTO runs VALUES (?,?)", ("run", json.dumps(run)))
            db.execute("INSERT INTO plan_snapshots VALUES (?,?,?,?,?)", ("run", 1, "head", ref, json.dumps(plan)))
            db.commit()
            details = {"question": "Refund policy?", "consequence": "A and B wait", "recommendation": "Refund",
                       "attempt": "attempt-1", "output": "worktree A", "affected_ids": ["A"]}
            # When A reports its question, C can still run.
            result = STATE["execute"](db, "report-question", ["refund", json.dumps(details)], ctx)
            db.commit()
            self.assertEqual({"action": "claim", "card": "C"}, STATE["select_action"](plan, result, verified_receipts=[]))
            STATE["execute"](db, "claim", ["worker-c", "C", "/worker-c"], ctx)
            db.commit()
            STATE["execute"](db, "register-claim", ["worker-c", "C", "/worker-c"], ctx)
            db.commit()
            # And C's assigned attempt independently blocks, then receives an explicit answer.
            details.update(question="History format?", affected_ids=["C"], attempt="attempt-2", output="worktree C")
            result = STATE["execute"](db, "report-question", ["format", json.dumps(details)], ctx)
            db.commit()
            self.assertEqual("wait", STATE["select_action"](plan, result, verified_receipts=[])["action"])
            STATE["execute"](db, "release-claim", ["worker-c", "Worktree preserved"], ctx)
            db.commit()
            STATE["execute"](db, "resolve-question", ["format", "Use JSON"], ctx)
            db.commit()
            db.close()
            # Then after restart A's full evidence remains, while C is ready.
            db = sqlite3.connect(path)
            result = STATE["saved_run"](db, "run")
            self.assertEqual(["refund"], [q["id"] for q in result["open_questions"]])
            self.assertEqual("worktree A", result["open_questions"][0]["output"])
            self.assertEqual({"action": "claim", "card": "C"}, STATE["select_action"](plan, result, verified_receipts=[]))
            # A cross-cutting question must name both branches; resolving it
            # leaves the earlier A question open.
            details.update(question="Shared contract?", affected_ids=["A", "C"])
            result = STATE["execute"](db, "report-question", ["shared", json.dumps(details)], ctx)
            db.commit()
            self.assertEqual("wait", STATE["select_action"](plan, result, verified_receipts=[])["action"])
            result = STATE["execute"](db, "resolve-question", ["shared", "Agreed"], ctx)
            db.commit()
            self.assertEqual(["refund"], [q["id"] for q in result["open_questions"]])
            self.assertEqual({"action": "claim", "card": "C"}, STATE["select_action"](plan, result, verified_receipts=[]))
            # A separate card can report and resolve a question while a staged
            # tree is checked or reviewed; its evidence stays untouched.
            for phase in ("CHECKED", "REVIEWED"):
                current = STATE["saved_run"](db, "run")
                current.update(state=phase, tree="reviewed-tree", checked_head="head",
                               checked_claim={"card": "C"}, reviewed_claim={"card": "C"})
                db.execute("UPDATE runs SET payload=? WHERE id=?", (json.dumps(current), "run"))
                db.commit()
                dirty_ctx = dict(ctx, staged_tree="reviewed-tree")
                details.update(question="Parallel decision?", affected_ids=["C"])
                updated = STATE["execute"](db, "report-question", [phase, json.dumps(details)], dirty_ctx)
                db.commit()
                self.assertEqual((phase, "reviewed-tree", {"card": "C"}),
                                 (updated["state"], updated["tree"], updated["reviewed_claim"]))
                updated = STATE["execute"](db, "resolve-question", [phase, "Answer"], dirty_ctx)
                db.commit()
                self.assertEqual((phase, "reviewed-tree", {"card": "C"}),
                                 (updated["state"], updated["tree"], updated["checked_claim"]))
            db.close()

    def test_public_runner_routes_question_commands(self):
        # Given the public entry point and a recording adapter.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "bin").mkdir()
            shutil.copy(Path(__file__).resolve().parents[4] / "bin/ai-runner", root / "bin/ai-runner")
            adapter = root / "skills/deliver-task/run.sh"
            adapter.parent.mkdir(parents=True)
            adapter.write_text('#!/bin/bash\nprintf "%s\\n" "$@"\n')
            adapter.chmod(0o755)
            for action, value in (("report-question", "{}"), ("resolve-question", "answer")):
                # When routing either question command, then all arguments reach the adapter.
                result = subprocess.run([str(root / "bin/ai-runner"), action, "run", "q", value],
                                        check=True, capture_output=True, text=True)
                self.assertEqual([action, "run", "q", value], result.stdout.splitlines())

    def test_adapter_accepts_question_with_dirty_worktree_and_staged_tree(self):
        # Given a linked integration worktree with staged and unstaged work.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            repo, worktree, bin_dir = root / "repo", root / "integration", root / "bin"
            repo.mkdir()
            bin_dir.mkdir()
            env = {key: value for key, value in os.environ.items()
                   if not key.upper().startswith("GIT_")}
            env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
                       GIT_CONFIG_SYSTEM=os.devnull, GIT_ATTR_NOSYSTEM="1")
            def git(*args, cwd=repo):
                return subprocess.run(["git", *args], cwd=cwd, env=env, check=True, capture_output=True, text=True).stdout.strip()
            template = root / "empty-template"
            template.mkdir()
            git("init", "-q", "--template", str(template))
            git("config", "user.name", "Test")
            git("config", "user.email", "test@example.test")
            (repo / "file").write_text("base\n")
            git("add", "file")
            git("commit", "-qm", "base")
            git("worktree", "add", "-qb", "codex/delivery-run", str(worktree))
            (worktree / "file").write_text("staged\n")
            git("add", "file", cwd=worktree)
            index_before = git("write-tree", cwd=worktree)
            (worktree / "file").write_text("unstaged\n")
            (worktree / "extra").write_text("untracked\n")
            docker = bin_dir / "docker"
            docker.write_text('#!/bin/bash\nprintf "%s\\n" "$@"\n')
            docker.chmod(0o755)
            env["PATH"] = str(bin_dir) + os.pathsep + env["PATH"]
            runner = Path(__file__).resolve().parents[4] / "bin/ai-runner"
            # When the public entry point records a question, then the adapter
            # reaches its storage boundary and leaves the index and worktree intact.
            result = subprocess.run([str(runner), "report-question", "run", "q", "{}"],
                                    cwd=worktree, env=env, capture_output=True, text=True, check=True)
            self.assertIn("report-question\nrun\n", result.stdout)
            self.assertEqual(index_before, git("write-tree", cwd=worktree))
            self.assertEqual("unstaged\n", (worktree / "file").read_text())
            self.assertEqual("untracked\n", (worktree / "extra").read_text())
