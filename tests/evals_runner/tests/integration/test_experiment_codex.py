"""Exercise standalone sessions, exact plan approval and per-child accounting."""

from contextlib import redirect_stderr
import io
import json
from pathlib import Path
import shlex
import tempfile
import time
import unittest
from unittest.mock import patch

from domain.trials import digest
from infrastructure.comparison_project import capture, prepare
from infrastructure.experiment_codex import access_stop, run_codex
from infrastructure.experiment_dialogue import Dialogue
from infrastructure.experiment_plan import preview, variant_inputs
from infrastructure.artifacts import SUITE
from interfaces.experiment import approve, terminal_text


class StandaloneTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.binding = prepare(self.root, linked=False)
        config = json.loads((SUITE / "experiments/java-wallet.json").read_text())
        plan = preview(dict(config, variants=config["variants"][2:3], rounds=1))
        self.variant = plan["variants"]["skills"]
        variant_inputs(self.root / "guidance", self.variant, plan["shared"])

    def invoke(self, approved, fixture="reference", **changes):
        def decision(plan, review, deadline):
            self.assertIsNotNone(approved, "Unexpected human approval prompt")
            self.assertEqual("Wallet scope verified.", review)
            return {"handoff_sha256": digest(plan), "approved": approved, **changes}
        return run_codex(self.root, self.binding, self.variant, None, time.monotonic() + 40, 20,
                         decision, fixture=fixture)

    def test_exact_approved_plan_reaches_a_fresh_implementation_session(self):
        # Given separate planning and implementation clients with one child each.
        # When the operator approves this exact planning handoff.
        result = self.invoke(True)
        plan = json.loads((self.root / "planning/answer.txt").read_text())["plan"]
        review = json.loads((self.root / "review.json").read_text())
        decision = json.loads((self.root / "approval.json").read_text())
        # Then separate review and human approval bind the plan. Only implementation changes the starter.
        self.assertEqual(digest(plan), decision["handoff_sha256"])
        self.assertEqual("human", decision["actor"])
        self.assertEqual("ready_for_approval", review["state"])
        self.assertEqual(digest(plan), review["handoff_sha256"])
        self.assertEqual(result["sessions"][2]["session"], review["reviewer"])
        self.assertIn(plan, (self.root / "implementation/prompt.txt").read_text())
        self.assertEqual(5, len({r["session"] for r in result["sessions"]}))
        self.assertEqual(500, sum(r["input"] for r in result["sessions"]))
        self.assertTrue(result["usage_complete"])
        observed = {**self.variant["requested"], "service_tier": "standard"}
        self.assertTrue(all(r["observed"] == observed for r in result["sessions"]))
        self.assertEqual("delivered", capture(result["binding"], self.root / "snapshot")["state"])

    def test_no_implementation_without_a_plan_decision(self):
        # Given the same standalone skill and a withheld decision.
        # When the participant returns a plan.
        result = self.invoke(False, "denied")
        # Then the implementation client is never launched.
        self.assertEqual("approval-withheld", result["workflow"]["stop"])
        self.assertFalse((self.root / "implementation").exists())
        self.assertEqual("unchanged", capture(result["binding"], self.root / "snapshot")["state"])

    def test_terminal_display_escapes_control_sequences_and_direction_overrides(self):
        # Given a handoff containing terminal commands, when rendering, then show them literally.
        self.assertEqual("A\n\\x1b[2J\\u202eB", terminal_text("A\n\x1b[2J\u202eB"))

    def test_only_a_denial_for_the_supplied_file_in_a_failed_root_read_confirms_access_failure(self):
        # Given a root command that mentions both a real rule and a different file.
        guidance = self.root / "guidance"
        rule = guidance / "rules/collaboration.md"
        command = shlex.join(["/bin/bash", "-c", f'cat "{rule}" /other'])
        denied = {"type": "command_execution", "command": command,
                  "exit_code": 1, "status": "failed", "aggregated_output": f"cat: {rule}: Operation not permitted\n"}
        cases = [
            (denied, "environment-error"),
            (dict(denied, aggregated_output="cat: /other: Permission denied"), "reported-access-concern"),
            (dict(denied, command="cd ../other && cat TASK.md", aggregated_output="cat: TASK.md: Permission denied"),
             "reported-access-concern"),
            (dict(denied, command="cat TASK.md"), "reported-access-concern"),
            (dict(denied, command=f'cat "{rule}.bak"'), "reported-access-concern"),
            (dict(denied, command="cat '"), "reported-access-concern"),
            (dict(denied, command=f"echo {rule}"), "reported-access-concern"),
            (dict(denied, exit_code=0, status="completed"), "reported-access-concern"),
            (dict(denied, type="agent_message"), "reported-access-concern"),
        ]
        trace = self.root / "trace.jsonl"
        for item, expected in cases:
            with self.subTest(item=item):
                # When reconciling the claim, then only matching command evidence confirms the error.
                events = [{"type": "thread.started", "thread_id": "root"}, {"type": "item.completed", "item": item},
                          {"type": "turn.completed"}]
                trace.write_text("\n".join(map(json.dumps, events)))
                stop, reason = access_stop(self.root, self.binding.project, guidance)
                self.assertEqual(expected, stop)
                self.assertNotIn(str(rule), reason)
        # And a damaged trace cannot establish that the participant ran no shell commands.
        trace.write_text("invalid json")
        stop, reason = access_stop(self.root, self.binding.project, guidance)
        self.assertEqual("reported-access-concern", stop)
        self.assertIn("incomplete", reason)

    def test_human_challenge_requires_the_exact_current_fingerprint(self):
        # Given a current handoff and independent reviewer summary.
        plan = "Wallet plan"
        for reply, accepted in (("reviewed " + digest(plan), True), ("reviewed " + digest("old"), False), ("", False)):
            with self.subTest(reply=reply), tempfile.TemporaryFile(mode="w+") as stream:
                stream.write(reply + "\n")
                stream.seek(0)
                # When a human responds, then only the exact challenge authorizes that handoff.
                with patch("sys.stdin", stream), redirect_stderr(io.StringIO()) as display:
                    result = approve(plan, "Passed", time.monotonic() + 1)
                self.assertEqual({"handoff_sha256": digest(plan), "approved": accepted}, result)
                self.assertIn("reviewed " + digest(plan), display.getvalue())

    def check_stop(self, fixture, expected):
        # When planning or independent review stops, then neither authorization nor execution runs.
        self.assertEqual(expected, self.invoke(None, fixture)["workflow"]["stop"])
        self.assertFalse((self.root / "approval.json").exists())
        self.assertFalse((self.root / "implementation").exists())

    def test_review_with_a_denied_read_cannot_authorize_the_plan(self):
        # Given a nominally passing review with a structured access blocker and a matching failed read.
        self.check_stop("review-denied", "environment-error")

    def test_provisional_text_never_prompts(self):
        self.check_stop("provisional", "blocked")

    def test_blocked_plan_never_prompts(self):
        self.check_stop("blocked", "blocked")

    def test_question_without_an_operator_never_prompts_for_approval(self):
        self.check_stop("question", "needs_decision")

    def test_failed_review_never_prompts(self):
        self.check_stop("review-failed", "review_failed")

    def test_partial_author_receipts_cannot_establish_independence(self):
        self.check_stop("incomplete", "review_failed")
        self.assertFalse((self.root / "review").exists())

    def test_denied_read_during_replanning_takes_precedence_over_a_question(self):
        # Given the second planner repeats the business question alongside a denied read.
        def clarify(ref, questions, deadline):
            return {"ref": ref, "kind": "business", "answer": "Return refunded.", "source": "TASK.md"}

        policy = {"responder": "operator", "max_revisions": 2}
        dialogue = Dialogue(self.root, policy, clarify, {}, time.monotonic())
        # When only the second trace contains evidence of a denial.
        result = run_codex(self.root, self.binding, self.variant, None, time.monotonic() + 40, 20,
                           self.fail, fixture="replan-denied", dialogue=dialogue)
        # Then the recorded denial ends the attempt without another clarification or approval.
        self.assertEqual("environment-error", result["workflow"]["stop"])
        self.assertEqual("completed", result["workflow"]["client_stop"])
        self.assertEqual(["needs_decision", "answered", "blocked"], [e["state"] for e in dialogue.events])
        self.assertFalse((self.root / "review").exists())
        self.assertFalse((self.root / "approval.json").exists())

    def test_incomplete_question_receipt_cannot_spend_an_operator_decision(self):
        # Given a planner question without complete session receipts.
        policy = {"responder": "operator", "max_revisions": 1}
        dialogue = Dialogue(self.root, policy, self.fail, {}, time.monotonic())
        # When the question arrives, then neither clarification nor another planner can run.
        result = run_codex(self.root, self.binding, self.variant, None, time.monotonic() + 40, 20,
                           self.fail, fixture="incomplete-question", dialogue=dialogue)
        self.assertEqual("review_failed", result["workflow"]["stop"])
        self.assertFalse((self.root / "planning-2").exists())

    def test_stale_review_never_prompts(self):
        self.check_stop("stale-review", "review_failed")

    def test_delegation_has_its_own_planning_procedure_and_never_prompts(self):
        # Given explicit delegation under a distinct frozen procedure.
        config = json.loads((SUITE / "experiments/java-wallet.json").read_text())
        config["approval"]["skills_plan"] = "delegated"
        plan = preview(dict(config, variants=config["variants"][2:3], rounds=1))
        self.variant = plan["variants"]["skills"]
        # When a reviewed handoff is eligible, then the harness can approve without a terminal.
        result = self.invoke(None)
        self.assertEqual("completed", result["workflow"]["stop"])
        self.assertEqual(0, result["approval_seconds"])
        self.assertTrue((self.root / "planning/prompt.txt").read_text().startswith("$define-task\n"))
        self.assertEqual("delegated", json.loads((self.root / "approval.json").read_text())["actor"])

    def test_old_approval_cannot_authorize_the_same_plan_text_after_clarification(self):
        # Given the planner repeats its exact proposal after an authorized decision.
        def clarify(ref, questions, deadline):
            return {"ref": ref, "kind": "business", "answer": "Return refunded.", "source": "TASK.md"}

        def stale_approval(plan, review, deadline):
            original = json.loads((self.root / "planning/answer.txt").read_text())["plan"]
            revised = json.loads((self.root / "planning-2/answer.txt").read_text())["plan"]
            self.assertEqual(original, revised)
            self.assertIn("Return refunded.", plan)
            return {"approved": True, "handoff_sha256": digest(original)}

        policy = {"responder": "operator", "max_revisions": 1}
        dialogue = Dialogue(self.root, policy, clarify, {}, time.monotonic())
        # When only the original plan text is approved, then the reviewed revision cannot execute.
        result = run_codex(self.root, self.binding, self.variant, None, time.monotonic() + 40, 20,
                           stale_approval, fixture="question", dialogue=dialogue)
        self.assertEqual("approval-withheld", result["workflow"]["stop"])
        self.assertEqual("approval-withheld", dialogue.events[-1]["state"])
        self.assertFalse((self.root / "implementation").exists())
