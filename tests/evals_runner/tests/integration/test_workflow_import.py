"""Import real offline runner checkpoints with separately supplied evidence."""

from copy import deepcopy
from decimal import Decimal
import json
import os
import runpy
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import infrastructure.delivery_checks as delivery_checks

from domain.measurements import Observation, Rejected, Snapshot, eligible, update
from domain.metric_fields import thaw_metrics
from functional.test_pipeline_e2e import DOCKER_STUB
from integration.test_workflow_prepare import CommittedSource
from infrastructure.workflow_import import event_reference, import_workflow
from domain.trials import digest
from infrastructure.artifacts import file_digest
from infrastructure.workflow_prepare import CASE, PROJECT_DIR, git, prepare_workflow


def scripted_container(_docker, snapshot, _image, suite):
    if suite != "hidden":
        raise AssertionError(f"Unexpected probe {suite}")
    command = [sys.executable, "-I", "-B", "-c", delivery_checks.RUNNER, suite]
    with (PROJECT_DIR / "acceptance.py").open("rb") as probe:
        result = subprocess.run(command, cwd=snapshot, stdin=probe, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, text=True, timeout=30)
    return result.returncode, result.stdout


class WorkflowImportTest(CommittedSource, unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="workflow-import-")
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name).resolve()
        self.run = root / "run"
        self.manifest = prepare_workflow(self.run, "control", "shuttle-test")
        self.status_path = self.run / "status.json"
        self.evidence_path = self.run / "evidence.json"
        self.checkout = root / "worktrees/delivery-shuttle-test/project"
        docker = root / "docker"
        docker.write_text(f"#!{sys.executable}\n" + DOCKER_STUB)
        docker.chmod(0o755)
        self.env = os.environ | {
            "PATH": str(root) + os.pathsep + os.environ["PATH"],
            "AI_RUNNER_WORKTREES": str(root / "worktrees"),
            "AI_DELIVERY_VOLUME": "test-runner",
            "AI_DELIVERY_E2E_STATE": str(root / "runner.sqlite3"),
            "GIT_AUTHOR_NAME": "Fixture", "GIT_AUTHOR_EMAIL": "eval@example.invalid",
            "GIT_COMMITTER_NAME": "Fixture", "GIT_COMMITTER_EMAIL": "eval@example.invalid",
        }
        self.command("start", (self.run / "brief.md").read_text().strip())
        self.initial = self.command("status")
        for binding in (patch("infrastructure.delivery_checks._local_docker", return_value=["scripted"]),
                        patch("infrastructure.delivery_checks.resolve_image", side_effect=lambda image, docker: image),
                        patch("infrastructure.delivery_checks._run", side_effect=scripted_container)):
            binding.start()
            self.addCleanup(binding.stop)

    def command(self, action, *args, input_text=None):
        cwd = self.run / "project" if action in ("start", "status") else self.checkout
        proc = subprocess.run([self.run / "runtime/bin/ai-runner", "--json", action, self.manifest["run"], *args],
                              cwd=cwd, env=self.env, text=True, capture_output=True, timeout=30, input=input_text)
        self.assertEqual(0, proc.returncode, proc.stderr)
        return proc.stdout.strip() if action == "save-plan" else json.loads(proc.stdout)

    def complete(self, *, ready_only=False, reference=True):
        for question in CASE["decisions"].values():
            self.command("ask", question)
            self.command("decide", "Yes, use that order.")
        plan = dict(repository=str(self.checkout), base=self.initial["base"], goal="Deliver Shuttle",
                    constraints=[], acceptance=["Bookings work"], tasks=[dict(
                        id="delivery", outcome="Implement bookings", allowed_paths=["shuttle.py"],
                        depends_on=[], checks=[dict(command="test", expected="pass")])])
        ref = self.command("save-plan", input_text=json.dumps(plan))
        self.command("plan-review", ref, "reviewer", "Scripted plan review")
        self.command("approve", ref, "Scripted human approval")
        self.command("assign", "worker")
        if reference:
            shutil.copyfile(PROJECT_DIR / "reference.py", self.checkout / "shuttle.py")
        (self.checkout / "README.md").write_text("Scripted delivery.\n")
        return self.record_delivery(ready_only=ready_only)

    def record_delivery(self, *, ready_only):

        worker = Path(self.command("status")["workers"][-1]["path"])
        for name in ("shuttle.py", "README.md"):
            shutil.copyfile(self.checkout / name, worker / name)
        git(self.checkout, "add", ".")
        tree = git(self.checkout, "write-tree")
        self.command("check", tree, "Scripted check")
        self.command("review", tree, "reviewer", "Scripted review")
        git(self.checkout, "commit", "-qm", "Record the scripted change")
        head = self.command("record")["head"]
        self.command("verify", head, "Scripted verification")
        self.command("ready", head, "Scripted walkthrough")
        if not ready_only:
            self.command("accept", head, "Scripted human acceptance")
        return self.command("status")

    def evidence(self, status, *, interrupted=False):
        binding = {key: self.manifest[key] for key in ("run", "task", "base", "configuration", "rubric")}
        binding.update(head=status["head"], client="codex-cli-0.177.4")
        team = self.manifest["team"][:1] if interrupted else self.manifest["team"]
        segments, parts = [], []
        for index, (role, model, effort) in enumerate(team):
            part_id = f"segment-{index}"
            segments.append({"id": part_id, "attempt": "first" if index < 3 else "retry",
                             "state": "interrupted" if index == 0 else "complete"})
            parts.append({
                "segment": part_id, "complete": True, "actor": f"private-{role}",
                "observed": dict(role=role, model=model, effort=effort),
                "phase": "implementation", "skill": "deliver-task", "participant_seconds": "4.5",
                "tokens": {"input_tokens": 12, "output_tokens": 3},
                "usd": "0.02", "basis": {"id": "test-rates", "date": "2026-12-23", "kind": "estimated"},
            })
        bundle = {"binding": binding, "state": "interrupted" if interrupted else "complete", "segments": segments,
                  "usage": {"binding": binding, "id": "scoped-usage", "elapsed_seconds": "5" if interrupted else "10",
                            "segments": parts}}
        if interrupted:
            return bundle
        gates = {"plan-review": ("plan-review", "independent"), "approve": ("approval", "human"),
                 "review": ("final-review", "independent"), "accept": ("acceptance", "human")}
        receipts = []
        points = iter(CASE["decisions"])
        for index, event in enumerate(status["events"]):
            action = event["action"]
            if action not in {*gates, "decide"}:
                continue
            receipt = {"binding": binding, "id": event_reference(status["id"], index, event),
                       "confirmed": True, "evidence": f"test-evidence-{index}"}
            if action == "decide":
                receipt.update(kind="decision", point=next(points), target=digest(event["args"][0]), source="human")
            else:
                kind, source = gates[action]
                receipt.update(kind=kind, source=source,
                               target=event["args"][-3] if action == "review" else event["args"][0])
            receipts.append(receipt)
        bundle.update(receipts=receipts, assessment={"binding": binding, "id": "assessment",
                                                     "grader_hash": self.manifest["grader_hash"],
                                                     "image": "sha256:" + "1" * 64, "independent": True,
                                                     "checks": dict.fromkeys(CASE["criteria"], True)})
        return bundle

    def import_files(self, status, evidence):
        def artifact(body):
            path = self.run / (digest(body) + ".json")
            path.write_text(json.dumps(body))
            return {"file": path.name, "sha256": file_digest(path)}

        evidence = deepcopy(evidence)
        evidence["receipts"] = [artifact(receipt) for receipt in evidence.get("receipts", [])]
        if "assessment" in evidence:
            evidence["assessment"] = artifact(evidence["assessment"])
        self.status_path.write_text(json.dumps(status))
        self.evidence_path.write_text(json.dumps(evidence))
        return import_workflow(self.run / "manifest.json", self.status_path, self.evidence_path)

    def saved_plan_status(self, *, stop_after_record=False, stop_after_ready=False):
        runner = runpy.run_path(str(self.run / "runtime/skills/deliver-task/state.py"))
        status = deepcopy(self.initial)
        events = status.pop("events")
        checkpoint = status
        snapshots = []

        def apply(action, args=(), plan=None):
            nonlocal checkpoint
            head = git(self.checkout, "rev-parse", "HEAD")
            tree = git(self.checkout, "write-tree")
            context = dict(id=status["id"], root=status["root"], head=head,
                           parents=git(self.checkout, "show", "-s", "--format=%P", head),
                           head_tree=git(self.checkout, "rev-parse", "HEAD^{tree}"),
                           staged_tree=tree, plan_blob="-", path_ok="no",
                           config_revision=self.manifest["runtime_revision"])
            if action == "save-plan":
                revision = checkpoint["plan_revision"] + 1
                ref = runner["snapshot_reference"](status["id"], revision, head, plan)
                event = dict(action=action, ref=ref, revision=revision, head=head,
                             utc=events[-1]["utc"])
                snapshots.append(dict(ref=ref, revision=revision, head=head, plan=plan))
            else:
                event = dict(action=action, args=list(args), head=head, tree=tree,
                             utc=events[-1]["utc"])
            checkpoint = runner["replay_saved_plan_event"](checkpoint, event, context, plan)
            if action != "save-plan":
                event["state"] = checkpoint["state"]
            events.append(event)
            return event

        for question in CASE["decisions"].values():
            apply("ask", [question])
            apply("decide", ["Yes, use that order."])
        plan = dict(repository=status["root"], base=status["base"], goal="Deliver Shuttle",
                    constraints=[], acceptance=["Bookings work"], tasks=[dict(
                        id="delivery", outcome="Implement bookings", allowed_paths=["shuttle.py"],
                        depends_on=[], checks=[dict(command="test", expected="pass")])])
        old = apply("save-plan", plan=plan)["ref"]
        apply("plan-review", [old, "reviewer", "First review"])
        apply("replan", ["Revise plan"])
        plan = deepcopy(plan)
        plan["goal"] = "Deliver revised Shuttle"
        ref = apply("save-plan", plan=plan)["ref"]
        apply("plan-review", [ref, "reviewer", "Independent review"])
        apply("approve", [ref, "Human approval"])
        apply("worker", ["worker", "shuttle.py"])
        shutil.copyfile(PROJECT_DIR / "reference.py", self.checkout / "shuttle.py")
        git(self.checkout, "add", ".")
        tree = git(self.checkout, "write-tree")
        apply("check", [tree, "Scripted check"])
        apply("review", [tree, "reviewer", "Scripted review"])
        git(self.checkout, "commit", "-qm", "Record the scripted change")
        apply("record")
        if stop_after_record:
            return checkpoint | {"events": events, "plan_snapshots": snapshots}
        head = git(self.checkout, "rev-parse", "HEAD")
        apply("verify", [head, "Scripted verification"])
        apply("ready", [head, "Scripted walkthrough"])
        if stop_after_ready:
            return checkpoint | {"events": events, "plan_snapshots": snapshots}
        apply("accept", [head, "Scripted acceptance"])
        return checkpoint | {"events": events, "plan_snapshots": snapshots}

    def test_replays_legacy_record_followed_by_card_bound_correction(self):
        # given: a ready implementation from the pre-card-evidence runner, without a receipt
        old = self.saved_plan_status(stop_after_ready=True)
        with sqlite3.connect(self.env["AI_DELIVERY_E2E_STATE"]) as db:
            checkpoint = {key: value for key, value in old.items() if key not in {"events", "plan_snapshots"}}
            db.execute("UPDATE runs SET payload=? WHERE id=?", (json.dumps(checkpoint), old["id"]))
            db.execute("DELETE FROM events WHERE id=?", (old["id"],))
            db.executemany("INSERT INTO events VALUES (?, ?)",
                           [(old["id"], json.dumps(event)) for event in old["events"]])
            db.execute("CREATE TABLE IF NOT EXISTS plan_snapshots (id TEXT, revision INTEGER, head TEXT, ref TEXT, content TEXT)")
            db.executemany("INSERT INTO plan_snapshots VALUES (?, ?, ?, ?, ?)",
                           [(old["id"], item["revision"], item["head"], item["ref"], json.dumps(item["plan"]))
                            for item in old["plan_snapshots"]])
        with self.assertRaises(AssertionError):
            self.command("verify", old["head"], "Cannot reuse old review")
        self.command("fix", "Refresh missing card evidence")
        self.command("assign", "correction")
        (self.checkout / "README.md").write_text("Correction.\n")

        # when: the correction is checked and reviewed with card-bound evidence
        status = self.record_delivery(ready_only=False)

        # then: a new reviewed receipt binds the card, and the full history imports
        self.assertEqual(["delivery"], [receipt["card"] for receipt in status["receipts"]])
        self.assertIsInstance(self.import_files(status, self.evidence(status)), Observation)

    def test_imports_parallel_cards_after_clean_merge_and_rejects_tampering(self):
        # given: two cards assigned from the same integration base
        def card(ident):
            return dict(id=ident, outcome=ident, allowed_paths=[ident], depends_on=[],
                        checks=[dict(command="test", expected="pass")])
        plan = dict(repository=str(self.checkout), base=self.initial["base"], goal="Deliver Shuttle",
                    constraints=[], acceptance=["Bookings work"], tasks=[card("A"), card("C")])
        ref = self.command("save-plan", input_text=json.dumps(plan))
        self.command("plan-review", ref, "reviewer", "Review")
        self.command("approve", ref, "Approval")
        self.command("assign", "alice", "A")
        self.command("assign", "chris", "C")
        claims = self.command("status")["claims"]
        paths = {claim["card"]: Path(claim["path"]) for claim in claims}
        for card_id in ("A", "C"):
            (paths[card_id] / card_id).write_text(card_id)
            (self.checkout / card_id).write_text(card_id)
            git(self.checkout, "add", card_id)
            tree = git(self.checkout, "write-tree")
            self.command("check", card_id, tree, "Checked")
            self.command("review", card_id, tree, "reviewer", "Reviewed")
            git(self.checkout, "commit", "-qm", card_id)
            self.command("record")

        # when: a completed card is blocked, unblocked and corrected
        self.command("fix", "Correct A")
        self.command("block", "A", "Waiting for decision")
        self.command("unblock", "A", "Decision made")
        correction = self.command("assign", "alice2", "A")
        correction_path = Path(next(c["path"] for c in correction["claims"] if c["card"] == "A"))
        (correction_path / "A").write_text("Corrected A")
        (self.checkout / "A").write_text("Corrected A")
        git(self.checkout, "add", "A")
        tree = git(self.checkout, "write-tree")
        self.command("check", "A", tree, "Correction checked")
        self.command("review", "A", tree, "reviewer", "Correction reviewed")
        git(self.checkout, "commit", "-qm", "Correct A")
        self.command("record")

        # then: the full multi-card block and correction history imports
        status = self.command("status")
        evidence = self.evidence(status, interrupted=True)
        self.assertIsInstance(self.import_files(status, evidence), Observation)

        # and: changing C's recorded worker tree cannot validate the combined tree
        forged = deepcopy(status)
        check = [event for event in forged["events"] if event["action"] == "check" and event["args"][0] == "C"][-1]
        check["worker_snapshot"]["tree"] = check["worker_snapshot"]["base_tree"]
        self.assertIsInstance(self.import_files(forged, evidence), Rejected)

    def test_replays_question_reporting_resolution_and_retry_for_single_and_multiple_cards(self):
        for cards in (("A",), ("A", "B", "C")):
            with self.subTest(cards=cards):
                plan = dict(repository=str(self.checkout), base=self.initial["base"], goal="Deliver Shuttle",
                            constraints=[], acceptance=["Bookings work"], tasks=[dict(
                                id=card, outcome=f"Implement {card}", allowed_paths=[f"{card}.py"],
                                depends_on=[], checks=[dict(command="test", expected="pass")]) for card in cards])
                ref = self.command("save-plan", input_text=json.dumps(plan))
                self.command("plan-review", ref, "reviewer", "Review")
                self.command("approve", ref, "Approval")
                details = dict(question="Which rule?", consequence="Cannot proceed", recommendation="Use A",
                               attempt="Checked evidence", output="No answer", affected_ids=["A"],
                               notification_limit=2)
                self.command("report-question", "q", json.dumps(details))
                self.command("retry-question", "q", "2")
                status = self.command("status")
                self.assertIsInstance(self.import_files(status, self.evidence(status, interrupted=True)), Observation)
                forged = deepcopy(status)
                next(event for event in forged["events"] if event["action"] == "retry-question")["ref"] = "forged"
                self.assertIsInstance(self.import_files(forged, self.evidence(forged, interrupted=True)), Rejected)
                self.command("resolve-question", "q", "Use A")
                status = self.command("status")
                self.assertIsInstance(self.import_files(status, self.evidence(status, interrupted=True)), Observation)
                if len(cards) == 1:
                    self.command("replan", "Add independent cards")

    def test_replays_unchecked_single_worker_shortcut(self):
        # given: a current single-card assignment through the worker shortcut
        plan = dict(repository=str(self.checkout), base=self.initial["base"], goal="Deliver Shuttle",
                    constraints=[], acceptance=["Bookings work"], tasks=[dict(
                        id="delivery", outcome="Implement bookings", allowed_paths=["shuttle.py"],
                        depends_on=[], checks=[dict(command="test", expected="pass")])])
        ref = self.command("save-plan", input_text=json.dumps(plan))
        self.command("plan-review", ref, "reviewer", "Review")
        self.command("approve", ref, "Approval")
        worker = self.run.parent / "shortcut-worker"
        git(self.checkout, "worktree", "add", "-qb", f"codex/worker-{self.manifest['run']}-shortcut", str(worker))
        self.command("worker", "shortcut", str(worker))

        # when: the unchecked checkpoint is imported
        status = self.command("status")

        # then: its implicit registered claim is reconstructed
        self.assertIsInstance(self.import_files(status, self.evidence(status, interrupted=True)), Observation)

        # when: the worker is released before any check
        self.command("release-claim", "shortcut", "Stopped and inspected")
        released = self.command("status")

        # then: replay reconstructs the claim before releasing it
        self.assertIsInstance(self.import_files(released, self.evidence(released, interrupted=True)), Observation)

    def test_imports_suspended_blocker_and_independent_card_and_rejects_tampering(self):
        def card(ident):
            return dict(id=ident, outcome=ident, allowed_paths=[ident], depends_on=[],
                        checks=[dict(command="test", expected="pass")])
        plan = dict(repository=str(self.checkout), base=self.initial["base"], goal="Deliver Shuttle",
                    constraints=[], acceptance=["Bookings work"], tasks=[card("A"), card("C")])
        ref = self.command("save-plan", input_text=json.dumps(plan))
        self.command("plan-review", ref, "reviewer", "Review")
        self.command("approve", ref, "Approval")
        assignment = self.command("assign", "alice", "A")
        worker = Path(assignment["claims"][0]["path"])
        (worker / "A").write_text("preserved worker output")
        (self.checkout / "A").write_text("preserved worker output")
        git(self.checkout, "add", "A")
        tree = git(self.checkout, "write-tree")
        self.command("check", "A", tree, "Checked")
        details = dict(question="Which rule?", consequence="Cannot proceed", recommendation="Use A",
                       attempt="Review", output="Saved worktree", affected_ids=["A"], notification_limit=1)
        self.command("report-question", "q", json.dumps(details))
        git(self.checkout, "reset", "--hard", "HEAD")
        head = git(self.checkout, "rev-parse", "HEAD")
        head_tree = git(self.checkout, "rev-parse", "HEAD^{tree}")
        runner = runpy.run_path(str(self.run / "runtime/skills/deliver-task/state.py"))
        context = dict(id=self.manifest["run"], root=str(self.checkout), head=head,
                       head_tree=head_tree, staged_tree=head_tree, parents="-", plan_blob="-", path_ok="yes")
        with sqlite3.connect(self.env["AI_DELIVERY_E2E_STATE"]) as db:
            for args, attempt_context in ((["alice", "missing"], context),
                                          (["unknown", "q"], context),
                                          (["alice", "q"], dict(context, staged_tree=tree))):
                with self.assertRaises(runner["Rejected"]):
                    runner["execute"](db, "suspend-blocked-claim", args, attempt_context)
                db.rollback()
            with db:
                runner["execute"](db, "suspend-blocked-claim", ["alice", "q"], context)
        self.command("release-claim", "alice", "Stopped and preserved")
        self.assertEqual("preserved worker output", (worker / "A").read_text())
        assignment = self.command("assign", "chris", "C")
        worker_c = Path(assignment["claims"][0]["path"])
        (worker_c / "C").write_text("independent")
        (self.checkout / "C").write_text("independent")
        git(self.checkout, "add", "C")
        tree_c = git(self.checkout, "write-tree")
        self.command("check", "C", tree_c, "Checked")
        self.command("review", "C", tree_c, "reviewer", "Reviewed")
        git(self.checkout, "commit", "-qm", "C")
        self.command("record")
        status = self.command("status")
        evidence = self.evidence(status, interrupted=True)
        self.assertIsInstance(self.import_files(status, evidence), Observation)
        for field in ("claim", "previous_state", "ref"):
            forged = deepcopy(status)
            event = next(e for e in forged["events"] if e["action"] == "suspend-blocked-claim")
            event[field] = "forged"
            self.assertIsInstance(self.import_files(forged, evidence), Rejected)

    def test_replays_claim_registration_and_release_before_checks(self):
        # given: a saved plan and a registered exclusive assignment
        plan = dict(repository=str(self.checkout), base=self.initial["base"], goal="Deliver Shuttle",
                    constraints=[], acceptance=["Bookings work"], tasks=[dict(
                        id="delivery", outcome="Implement bookings", allowed_paths=["shuttle.py"],
                        depends_on=[], checks=[dict(command="test", expected="pass")])])
        ref = self.command("save-plan", input_text=json.dumps(plan))
        self.command("plan-review", ref, "reviewer", "Review")
        self.command("approve", ref, "Approval")
        self.command("assign", "worker")
        claimed = self.command("status")
        self.assertIsInstance(self.import_files(claimed, self.evidence(claimed, interrupted=True)), Observation)

        # when: the operator releases the inspected worker
        self.command("release-claim", "worker", "Stopped and inspected")
        released = self.command("status")

        # then: the released claim remains verifiable in the history
        self.assertIsInstance(self.import_files(released, self.evidence(released, interrupted=True)), Observation)
        forged = deepcopy(released)
        next(event for event in forged["events"] if event["action"] == "release-claim")["claim"]["card"] = "other"
        self.assertIsInstance(self.import_files(forged, self.evidence(forged, interrupted=True)), Rejected)

    def test_saved_plan_replay_binds_snapshot_review_and_approval(self):
        status = self.saved_plan_status()
        evidence = self.evidence(status)
        result = self.import_files(status, evidence)
        self.assertIsInstance(result, Observation)
        self.assertTrue(eligible(result))
        self.assertNotIn("Deliver revised Shuttle", repr(result))

        changed = deepcopy(status)
        changed["plan_snapshots"][-1]["plan"]["goal"] = "Substituted"
        self.assertIsInstance(self.import_files(changed, evidence), Rejected)
        changed = deepcopy(status)
        changed["plan_snapshots"].pop()
        self.assertIsInstance(self.import_files(changed, evidence), Rejected)
        changed = deepcopy(status)
        approval = next(event for event in changed["events"] if event["action"] == "approve")
        approval["args"][0] = changed["plan_snapshots"][0]["ref"]
        self.assertIsInstance(self.import_files(changed, evidence), Rejected)
        for kind in ("plan-review", "approval"):
            with self.subTest(stale_receipt=kind):
                stale_receipt = deepcopy(evidence)
                receipts = [receipt for receipt in stale_receipt["receipts"] if receipt["kind"] == kind]
                receipts[-1]["target"] = status["plan_snapshots"][0]["ref"]
                self.assertFalse(self.import_files(status, stale_receipt).verified)

    def test_multi_card_snapshot_cannot_use_legacy_single_card_history(self):
        # given: a completed legacy single-card history with a forged second card
        status = self.saved_plan_status()
        snapshot = status["plan_snapshots"][-1]
        card = deepcopy(snapshot["plan"]["tasks"][0])
        card.update(id="B", depends_on=["delivery"])
        snapshot["plan"]["tasks"].append(card)
        runner = runpy.run_path(str(self.run / "runtime/skills/deliver-task/state.py"))
        old_ref = snapshot["ref"]
        new_ref = runner["snapshot_reference"](status["id"], snapshot["revision"], snapshot["head"], snapshot["plan"])
        status = json.loads(json.dumps(status).replace(old_ref, new_ref))
        status["multi_card"] = True

        # when: importing the forged history
        result = self.import_files(status, self.evidence(status))

        # then: multi-card transitions require transactional card evidence
        self.assertIsInstance(result, Rejected)

    def test_replays_saved_plan_after_replanning_and_stashing_staged_work(self):
        # given: an approved plan and checked, staged implementation work
        for question in CASE["decisions"].values():
            self.command("ask", question)
            self.command("decide", "Yes, use that order.")
        plan = dict(repository=str(self.checkout), base=self.initial["base"], goal="Deliver Shuttle",
                    constraints=[], acceptance=["Bookings work"], tasks=[dict(
                        id="delivery", outcome="Implement bookings", allowed_paths=["shuttle.py"],
                        depends_on=[], checks=[dict(command="test", expected="pass")],
                        decisions=[{"rate": 0.1}])])
        ref = self.command("save-plan", input_text=json.dumps(plan))
        self.command("plan-review", ref, "reviewer", "First review")
        self.command("approve", ref, "Human approval")
        self.command("assign", "worker")
        shutil.copyfile(PROJECT_DIR / "reference.py", self.checkout / "shuttle.py")
        git(self.checkout, "add", ".")
        tree = git(self.checkout, "write-tree")
        worker = Path(self.command("status")["workers"][-1]["path"])
        shutil.copyfile(self.checkout / "shuttle.py", worker / "shuttle.py")
        self.command("check", tree, "First check")

        # when: planning resumes after the staged work is put aside
        git(self.checkout, "stash", "push", "-m", "pending implementation")
        self.command("fix", "Return checked work for replanning")
        self.command("release-claim", "worker", "Stopped and inspected worker")
        self.command("replan", "Revise plan")
        plan["goal"] = "Deliver revised Shuttle"
        revised = self.command("save-plan", input_text=json.dumps(plan))
        self.command("plan-review", revised, "reviewer", "Revised review")
        self.command("approve", revised, "Revised approval")
        self.command("assign", "revised-worker")
        git(self.checkout, "stash", "pop", "--index")
        status = self.record_delivery(ready_only=False)

        # then: the actual runner history imports through the complete recovery
        result = self.import_files(status, self.evidence(status))
        self.assertIsInstance(result, Observation)
        self.assertTrue(eligible(result))

    def test_version_one_cannot_replay_legacy_staged_plan_without_snapshot(self):
        # given: a valid legacy plan review and approval without saved snapshots
        runner = runpy.run_path(str(self.run / "runtime/skills/deliver-task/state.py"))
        status = deepcopy(self.initial)
        events = status.pop("events")
        status.pop("workflow_version")
        plan = self.checkout / "documentation/tasks" / status["id"] / "plan.md"
        plan.parent.mkdir(parents=True)
        plan.write_text("Legacy staged plan\n")
        git(self.checkout, "add", ".")
        head = status["head"]
        tree = git(self.checkout, "write-tree")
        context = dict(id=status["id"], root=status["root"], head=head,
                       parents=git(self.checkout, "show", "-s", "--format=%P", head),
                       head_tree=git(self.checkout, "rev-parse", head + "^{tree}"),
                       staged_tree=tree, plan_blob=git(self.checkout, "rev-parse", f"{tree}:documentation/tasks/{status['id']}/plan.md"),
                       path_ok="yes", config_revision=self.manifest["runtime_revision"])
        for action, args in (("plan-review", [tree, "reviewer", "Review"]),
                             ("approve", [tree, "Approval"])):
            status = runner["transition"](status, action, args, context)
            events.append(dict(action=action, args=args, head=head, tree=tree,
                               state=status["state"], utc=events[-1]["utc"]))
        status["events"] = events
        evidence = self.evidence(status, interrupted=True)
        self.assertIsInstance(self.import_files(status, evidence), Observation)

        # when: that legacy history claims to be version one
        status["workflow_version"] = 1

        # then: replay requires the version-one saved-plan transitions
        self.assertIsInstance(self.import_files(status, evidence), Rejected)

    def test_imports_legacy_ready_checkpoint_without_handoff_references(self):
        # Given a prior modern runner's ready checkpoint.
        status = self.complete(ready_only=True)
        for event in status["events"]:
            if event["action"] in {"verify", "ready"}:
                event.pop("ref")
        # When imported, replay validates the plan, receipts and HEAD at each gate.
        # Then the original checkpoint remains importable without inventing evidence.
        self.assertIsInstance(self.import_files(status, self.evidence(status)), Observation)

    def test_complete_status_needs_separate_independent_review_and_human_acceptance(self):
        status = self.complete()
        evidence = self.evidence(status)
        result = self.import_files(status, evidence)

        self.assertIsInstance(result, Observation)
        self.assertTrue(eligible(result))
        self.assertEqual((Decimal("100"), Decimal("0.08"), True), (result.score, result.usd, result.accepted))
        metrics = thaw_metrics(result.details)
        self.assertEqual(("10", "18.0"), (metrics["elapsed_seconds"], metrics["participant_seconds"]))
        self.assertEqual(48, metrics["usage"]["input_tokens"])
        self.assertEqual(2, metrics["attempts"])
        self.assertNotIn("private-", repr(result))
        self.assertEqual(result, self.import_files(status, evidence))

        for action, field, value in (("check", "card", "another-card"),
                                     ("review", "card", "another-card"),
                                     ("check", "snapshot", status["base"])):
            with self.subTest(action=action, field=field):
                forged = deepcopy(status)
                event = next(item for item in forged["events"] if item["action"] == action)
                if field == "card":
                    event["args"][0] = value
                else:
                    event["worker_snapshot"]["head"] = value
                    event["worker_snapshot"]["tree"] = "0" * 40
                self.assertIsInstance(self.import_files(forged, evidence), Rejected)

        # Earlier modern histories omitted the plan reference from handoff events.
        legacy = deepcopy(status)
        for event in legacy["events"]:
            if event["action"] in {"verify", "ready", "accept"}:
                event.pop("ref")
        self.assertIsInstance(self.import_files(legacy, self.evidence(legacy)), Observation)

        for action in ("verify", "ready", "accept"):
            for field, value in (("ref", "another-plan"), ("head", status["base"])):
                with self.subTest(action=action, field=field):
                    forged = deepcopy(status)
                    event = next(item for item in forged["events"] if item["action"] == action)
                    event[field] = value
                    self.assertIsInstance(self.import_files(forged, evidence), Rejected)

        self.import_files(status, evidence)
        selected = json.loads(self.evidence_path.read_text())
        approval = self.run / selected["receipts"][3]["file"]
        approval.write_bytes(approval.read_bytes() + b"\n")
        changed = import_workflow(self.run / "manifest.json", self.status_path, self.evidence_path)
        self.assertIsInstance(changed, Rejected)
        self.assertIn("artifact is missing or changed", changed.message)

        # A recorded acceptance, or a separately supplied receipt with a stale target, leaves a gap.
        evidence["receipts"][-1]["target"] = status["base"]
        gap = self.import_files(status, evidence)
        self.assertEqual(("unverified", None), (gap.status, gap.accepted))
        evidence["receipts"] = [receipt for receipt in evidence["receipts"] if receipt["source"] == "human"]
        gap = self.import_files(status, evidence)
        self.assertFalse(gap.verified)

    def test_resume_keeps_prior_segment_usage_and_missing_coverage_has_no_total(self):
        first = self.import_files(self.initial, self.evidence(self.initial, interrupted=True))
        self.assertIsInstance(first, Observation)
        self.assertEqual(("interrupted", Decimal("0.02")), (first.status, first.usd))
        previous = update(Snapshot(), (first,))
        status = self.complete()
        evidence = self.evidence(status)
        evidence["usage"]["segments"][-1].pop("usd")
        evidence["usage"]["segments"][-1].pop("basis")
        latest = self.import_files(status, evidence)
        self.assertIsInstance(latest, Observation)
        snapshot = update(previous, (latest, latest))
        self.assertIsInstance(snapshot, Snapshot)
        self.assertEqual(1, len(snapshot.rows))
        self.assertFalse(snapshot.partials)
        self.assertIsNone(latest.usd)
        self.assertEqual("0.02", thaw_metrics(latest.details)["segments"][0]["usd"])

        evidence.pop("usage")
        missing = self.import_files(status, evidence)
        self.assertEqual(("unverified", None), (missing.status, missing.usd))

    def test_rejects_cross_run_reused_usage_and_wrong_project_head(self):
        status = self.complete()
        evidence = self.evidence(status)
        for key in ("run", "head", "configuration"):
            changed = deepcopy(evidence)
            changed["usage"]["binding"][key] = "different"
            with self.subTest(key=key):
                self.assertIsInstance(self.import_files(status, changed), Rejected)
        changed = deepcopy(evidence)
        changed["usage"]["segments"].append(changed["usage"]["segments"][0])
        self.assertIsInstance(self.import_files(status, changed), Rejected)
        self.assertIsInstance(self.import_files(status | {"head": "a" * 40}, evidence), Rejected)

    def test_rejects_forged_grades_removed_transitions_and_uncommitted_revision(self):
        status = self.complete(reference=False)
        evidence = self.evidence(status)
        forged = self.import_files(status, evidence)
        self.assertIsInstance(forged, Rejected)
        self.assertIn("disagrees", forged.message)

        stripped = deepcopy(status)
        stripped["events"] = [event for event in stripped["events"]
                              if event["action"] not in {"worker", "check", "record", "verify", "ready"}]
        rejected = self.import_files(stripped, evidence)
        self.assertIsInstance(rejected, Rejected)
        self.assertIn("transition", rejected.message)

        invalid = self.manifest | {"revision": "a" * 40}
        (self.run / "manifest.json").write_text(json.dumps(invalid))
        self.assertIn("original committed", self.import_files(status, evidence).message)

    def test_corrected_ready_checkpoint_advances_with_cumulative_usage(self):
        ready = self.complete(ready_only=True, reference=False)
        partial = self.evidence(ready)
        partial["assessment"]["checks"] = {key: key == "walk-up-sales-still-work" for key in CASE["criteria"]}
        initial = self.import_files(ready, partial)
        self.assertIsInstance(initial, Observation)
        self.assertEqual(("unverified", Decimal("0.08"), 5), (initial.status, initial.usd, initial.critical))
        self.assertLess(initial.score, Decimal("15"))

        self.command("fix", "Follow-up correction")
        self.command("assign", "worker-correction")
        fixing = self.command("status")
        self.assertEqual(ready["head"], fixing["head"])
        failed_segment = {"id": "correction", "attempt": "correction", "state": "error"}
        gap = self.evidence(fixing)
        del gap["assessment"]
        gap["segments"].append(failed_segment)
        gap["usage"]["elapsed_seconds"] = "11"
        previous = update(Snapshot(), (initial,))
        pending_by_state = {}
        correction_by_state = {}
        for state in ("interrupted", "error"):
            with self.subTest(state=state):
                correction = self.import_files(fixing, gap | {"state": state})
                self.assertIsInstance(correction, Observation)
                self.assertEqual(state, correction.status)
                metrics = thaw_metrics(correction.details)
                self.assertEqual((5, 4, 3, 1), tuple(metrics[key] for key in
                                                      ("expected_segments", "observed_segments", "attempts", "failures")))
                self.assertEqual({"id": digest("correction"), "attempt_id": digest("correction"),
                                  "usage_observed": False, "failures": 1}, metrics["segments"][-1])
                self.assertIsNone(correction.usd)
                pending = update(previous, (correction, initial, correction))
                self.assertIsInstance(pending, Snapshot)
                self.assertFalse(pending.rows)
                pending_metrics = thaw_metrics(pending.partials[0].details)
                prior_grade = pending_metrics["provisional_grade"]
                self.assertEqual((ready["head"], str(initial.score), 5),
                                 (prior_grade["revision"], prior_grade["score"], prior_grade["critical"]))
                self.assertEqual("0.02", pending_metrics["segments"][0]["usd"])
                pending_by_state[state] = pending
                correction_by_state[state] = correction

        shutil.copyfile(PROJECT_DIR / "reference.py", self.checkout / "shuttle.py")
        (self.checkout / "README.md").write_text("Corrected scripted delivery.\n")
        accepted = self.record_delivery(ready_only=False)
        evidence = self.evidence(accepted)
        evidence["segments"].extend((failed_segment, {"id": "retry-correction", "attempt": "retry-correction",
                                                       "state": "complete"}))
        evidence["usage"]["elapsed_seconds"] = "12"
        failed_usage = deepcopy(evidence["usage"]["segments"][0])
        failed_usage.update(segment="correction", usd="0")
        correction = deepcopy(evidence["usage"]["segments"][0])
        correction["segment"] = "retry-correction"
        evidence["usage"]["segments"].extend((failed_usage, correction))
        latest = self.import_files(accepted, evidence)
        self.assertIsInstance(latest, Observation)
        self.assertEqual((initial.uid, "pass", Decimal("0.10"), Decimal("100"), 0),
                         (latest.uid, latest.status, latest.usd, latest.score, latest.critical))
        pending_snapshots = pending_by_state | {"standalone-error": update(Snapshot(), (correction_by_state["error"],))}
        for name, pending in pending_snapshots.items():
            with self.subTest(recovery=name):
                state = name.removeprefix("standalone-")
                earlier = correction_by_state[state]
                snapshot = update(pending, (latest, initial, earlier, latest))
                self.assertIsInstance(snapshot, Snapshot)
                self.assertEqual(latest, snapshot.rows[0].observation)
                self.assertFalse(snapshot.partials)

    def test_usage_inventory_preserves_missing_segment_gap(self):
        status = self.complete()
        evidence = self.evidence(status)
        evidence["usage"]["segments"].pop()
        result = self.import_files(status, evidence)
        self.assertIsInstance(result, Observation)
        metrics = thaw_metrics(result.details)
        self.assertEqual((4, 3, 4), (metrics["expected_segments"], metrics["observed_segments"], len(metrics["segments"])))
        self.assertFalse(metrics["segments"][-1]["usage_observed"])
        self.assertEqual(("unverified", None), (result.status, result.usd))

        complete = self.import_files(status, self.evidence(status))
        self.assertIsInstance(complete, Observation)
        refreshed = update(update(Snapshot(), (result,)), (complete,))
        self.assertEqual(complete, refreshed.rows[0].observation)
        self.assertFalse(refreshed.partials)
