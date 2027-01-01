"""Exercise the experiment task adapter through a local CLI protocol stub and Git."""

import json
import os
from pathlib import Path
import signal
import sys
import tempfile
import time
import unittest

from infrastructure.comparison_project import capture, prepare
from infrastructure.experiment_plan import ROLES
from infrastructure.experiment_task import run_task
from infrastructure.codex_client import isolated_home


STARTING_REF = "1" * 64
REVISED_REF = f"{2:064x}"
CLARIFICATION = "A Wallet may start with a zero balance."
QUESTION = "May an opening Wallet balance be zero?"


class RecordingDialogue:
    def __init__(self, *answers):
        self.answers = iter(answers)
        self.events = []
        self.deadlines = []

    def clarify(self, ref, questions, deadline, *, starts):
        self.events.append(("needs_decision", ref, {"questions": questions}))
        self.deadlines.append(deadline)
        return next(self.answers, None)

    def record(self, state, ref, **facts):
        self.events.append((state, ref, facts))


class ExperimentTask(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        source = Path(__file__).resolve().parents[1] / "fixtures" / "experiment_task_stub.py"
        self.runner = self.root / "ai-runner"
        self.runner.write_text(f"#!{sys.executable}\n" + source.read_text())
        self.runner.chmod(0o700)

    def plan(self, parallelism):
        choice = {"model": "gpt-6.1-terra", "effort": "low"}
        team = dict.fromkeys(ROLES, choice)
        recipe = {
            "setup": [], "checks": [["trusted-wallet-check", "public"], ["trusted-wallet-check", "submitted"]],
            "models": team, "parallel": parallelism,
            "environment": {"suites": [{"id": "public"}, {"id": "submitted"}]},
            "maxCalls": 14, "planRevisions": 1, "corrections": 2, "timeoutSeconds": 10,
        }
        launcher = {"revision": "a" * 40, "path": "config/models.json", "digest": "sha256:" + "b" * 64}
        return {
            "launcher": launcher, "requested": {"provider": "openai", "service_tier": "default", **choice},
            "recipe": recipe, "parallelism": parallelism,
            "task_settings": {"project": {**recipe, "policy": "a" * 64, "recipePath": "../task/recipe.json"},
                              "team": team, "launcher": launcher},
            "prompt": "Make the Wallet change within the stated scope.\n\nUse the fixed check descriptions.",
        }

    def invoke(self, mode, parallelism=1, seconds=30, *, dirty_source=False, verify_runtime=lambda: None,
               dialogue=None, budget=None, planning_mode=None):
        root = self.root / f"{mode}-{parallelism}"
        binding = prepare(root, linked=False)
        if dirty_source:
            (binding.project / "README.md").write_text("Drifted starter\n")
        with isolated_home(None) as env:
            variant = self.plan(parallelism)
            if budget:
                variant["recipe"].update(budget)
                variant["task_settings"]["project"].update(budget)
            if planning_mode is not None:
                variant["planning_mode"] = planning_mode
                variant["recipe"]["planningMode"] = planning_mode
                variant["task_settings"]["project"]["planningMode"] = planning_mode
            result = run_task(root, binding, variant, {**env, "TASK_STUB_MODE": mode},
                              time.monotonic() + seconds, runner=self.runner, verify_runtime=verify_runtime,
                              dialogue=dialogue)
        return root, binding, result

    def commands(self, root):
        path = root / "task" / "commands.jsonl"
        return [json.loads(row) for row in path.read_text().splitlines()] if path.exists() else []

    def test_both_recipes_run_against_one_frozen_scope_and_report_only_once(self):
        # Given matched serial and parallel recipes and fresh clean projects.
        for parallelism in (1, 2):
            with self.subTest(parallelism=parallelism):
                # When the local task CLI returns a completed worktree.
                root, starter, result = self.invoke("ready", parallelism)

                # Then approval uses the reviewed full reference, and accounting uses one cumulative report.
                plan, reviewed, approve, execute, report = self.commands(root)
                self.assertEqual(self.plan(parallelism)["prompt"], plan[1])
                self.assertEqual(self.plan(parallelism)["recipe"], json.loads(Path(plan[3]).read_text()))
                self.assertEqual(["approve", "a0123456789b", "--ref", "1" * 64, "--delegated"], approve)
                self.assertEqual(["execute", "a0123456789b", "--live", "--trust-project"], execute)
                self.assertEqual(["report", "a0123456789b"], reviewed)
                self.assertEqual(reviewed, report)
                self.assertEqual({"stop": "completed", "stage": "ready", "corrections": 0,
                                  "handoff_present": True, "internal_ready": True}, result["workflow"])
                self.assertEqual(0, result["approval_seconds"])
                self.assertTrue(result["usage_complete"], result)
                self.assertEqual(["planner", "planReviewer", "implementer", "finalReviewer"],
                                 [call["role"] for call in result["sessions"]])
                self.assertEqual(40, sum(call["input"] for call in result["sessions"]))
                self.assertTrue(all(call["responses"] is None for call in result["sessions"]))
                self.assertTrue(all(call["observed"]["service_tier"] is None for call in result["sessions"]))

                # And the bound source is the runner's worktree, whose committed patch can be frozen.
                target = result["binding"]
                self.assertEqual(starter.common_dir, target.common_dir)
                self.assertNotEqual(starter.project, target.project)
                captured = capture(target, root / "candidate")
                self.assertEqual("delivered", captured["state"], captured)
                self.assertTrue(captured["clean"])
                self.assertEqual(1, captured["commits"])
                self.assertEqual(captured["revision"], json.loads(result["handoff"])["head"])
                self.assertEqual(self.plan(parallelism)["launcher"], json.loads(result["handoff"])["launcher"])
                self.assertEqual("sha256:" + "c" * 64, json.loads(result["handoff"])["guidanceDigest"])
                self.assertEqual("Wallet delivery\n", (root / "candidate" / "README.md").read_text())

    def test_plan_and_approval_evidence_gate_execution(self):
        # Given rejected editable scope or mismatched approval inputs.
        for mode, actions in {
            "scope": ["plan", "report"], "recipe": ["plan", "report"], "team": ["plan", "report"],
            "base": ["plan", "report"], "approval": ["plan", "report", "approve", "report"],
            "launcher": ["plan", "report"], "missing-guidance": ["plan", "report"],
            "approval-guidance": ["plan", "report", "approve", "report"],
            "reviewed-report": ["plan", "report", "report"],
        }.items():
            with self.subTest(mode=mode):
                # When the adapter evaluates the evidence.
                root, _, result = self.invoke(mode)

                # Then it withholds dependent commands and captures no candidate.
                self.assertEqual(actions, [command[0] for command in self.commands(root)])
                self.assertEqual("error", result["workflow"]["stop"])
                self.assertIsNone(result["binding"])
                self.assertIsNone(result["handoff"])
                self.assertTrue(result["gaps"])

    def test_settled_question_stops_without_an_admitted_answer(self):
        # Given no dialogue or a dialogue that declines a verified question.
        for parallelism, dialogue in enumerate((None, RecordingDialogue()), 1):
            with self.subTest(dialogue=dialogue):
                # When the task stops at that question.
                root, _, result = self.invoke("question", parallelism, dialogue=dialogue)

                # Then neither revision nor approval is attempted.
                self.assertEqual(["plan", "report"], [row[0] for row in self.commands(root)])
                self.assertEqual("needs_decision", result["workflow"]["stop"])
                self.assertEqual("questions", result["workflow"]["stage"])
                self.assertTrue(result["usage_complete"], result)
                self.assertIsNone(result["binding"])
                if dialogue is not None:
                    self.assertEqual([("needs_decision", STARTING_REF, {"questions": [QUESTION]})], dialogue.events)

    def test_review_questions_and_retained_evidence_use_the_verified_clarification_path(self):
        # Given a reviewer who needs a decision or a planner replying to a request for evidence.
        for mode in ("review-question", "question-retained-evidence"):
            with self.subTest(mode=mode):
                dialogue = RecordingDialogue(CLARIFICATION)
                # When the operator answers the business question.
                root, _, result = self.invoke(mode, dialogue=dialogue)
                # Then only the question reaches the operator and only the revised plan is approved.
                self.assertEqual("completed", result["workflow"]["stop"])
                self.assertEqual([("needs_decision", STARTING_REF, {"questions": [QUESTION]})],
                                 [event for event in dialogue.events if event[0] == "needs_decision"])
                self.assertEqual([REVISED_REF], [row[3] for row in self.commands(root) if row[0] == "approve"])

    def test_missing_evidence_alone_stops_without_an_operator_question(self):
        # Given a reviewer who still needs evidence after the last automatic revision.
        dialogue = RecordingDialogue(CLARIFICATION)
        # When the adapter verifies the stopped review.
        root, _, result = self.invoke("missing-evidence", dialogue=dialogue)
        # Then it records a blocker and never requests a business decision.
        self.assertEqual("blocked", result["workflow"]["stop"])
        self.assertEqual(["blocked"], [event[0] for event in dialogue.events])
        self.assertEqual(["plan", "report"], [row[0] for row in self.commands(root)])

    def test_unverified_question_is_never_passed_to_the_operator(self):
        # Given inconsistent guidance, a missing session or a different recorded answer.
        for mode in ("question-pending", "question-report", "question-receipt", "review-question-no-receipt",
                     "unresolved-question", "unresolved-evidence", "question-retained-no-receipt",
                     "review-question-conflict", "review-verdict-conflict", "question-stale-guidance"):
            with self.subTest(mode=mode):
                dialogue = RecordingDialogue(CLARIFICATION)

                # When handling the task's alleged question.
                root, _, result = self.invoke(mode, dialogue=dialogue)

                # Then only reads follow planning.
                self.assertTrue(all(row[0] == "report" for row in self.commands(root)[1:]))
                self.assertEqual([], dialogue.events)
                self.assertEqual("error", result["workflow"]["stop"])
                self.assertIsNone(result["binding"])

    def test_exhausted_or_unknown_native_budget_preserves_the_question_without_prompting(self):
        # Given no eligible next launch under the frozen recipe.
        for mode, budget, stop in (("question", {"maxCalls": 1}, "budget-exhausted"),
                                   ("question-tokens", {"maxTokens": 15}, "budget-exhausted"),
                                   ("question-unknown", {"maxTokens": 15}, "budget-unverified")):
            with self.subTest(mode=mode):
                dialogue = RecordingDialogue(CLARIFICATION)
                # When the verified planner asks, then neither operator nor revision is invoked.
                root, _, result = self.invoke(mode, dialogue=dialogue, budget=budget)
                self.assertEqual(["plan", "report"], [row[0] for row in self.commands(root)])
                self.assertEqual([], dialogue.deadlines)
                self.assertEqual("needs_decision", dialogue.events[0][0])
                self.assertEqual(stop, result["workflow"]["stop"])

    def test_revision_preserves_a_prior_blocking_review_until_the_fresh_review_passes(self):
        # Given a qualifying question with prior review findings and an admitted instruction.
        dialogue = RecordingDialogue(CLARIFICATION)

        # When responding to the question during the same attempt.
        root, _, result = self.invoke("question-retained-review", dialogue=dialogue)

        # Then the exact instruction, prior reference and original recipe are forwarded once.
        plan, questions, revise, reviewed, approve, execute, report = self.commands(root)
        self.assertEqual(["revise", questions[1], CLARIFICATION, "--ref", STARTING_REF, "--config", plan[3], "--live"],
                         revise)
        self.assertEqual(["approve", questions[1], "--ref", REVISED_REF, "--delegated"], approve)
        self.assertEqual(questions, reviewed)
        self.assertEqual(["execute", questions[1], "--live", "--trust-project"], execute)
        self.assertEqual(questions, report)
        self.assertEqual([
            ("needs_decision", STARTING_REF, {"questions": [QUESTION]}),
            ("ready_for_approval", REVISED_REF, {"reviewer": "local-session-5", "starts": 5}),
            ("approved", REVISED_REF, {"actor": "delegated"}),
        ], dialogue.events)
        # And both the original and revised receipts contribute to the cumulative usage once.
        self.assertEqual("completed", result["workflow"]["stop"])
        self.assertTrue(result["usage_complete"], result)
        self.assertEqual(["planner", "planReviewer", "planner", "planner", "planReviewer", "implementer",
                          "finalReviewer"], [call["role"] for call in result["sessions"]])
        self.assertEqual(70, sum(call["input"] for call in result["sessions"]))
        self.assertEqual(REVISED_REF, json.loads(result["handoff"])["ref"])
        evidence = root / "task"
        self.assertEqual([QUESTION],
                         json.loads((evidence / "questions.stdout.json").read_text())["plan"]["questions"])
        self.assertEqual([CLARIFICATION], json.loads((evidence / "revise-2.stdout.json").read_text())["instructions"])

    def test_each_revision_uses_its_own_reference_files_and_the_original_deadline(self):
        # Given answers to two successive verified business questions.
        second = "The maximum is 2147483647 cents."
        dialogue = RecordingDialogue(CLARIFICATION, second)

        # When the plan remains in questions after the first revision.
        root, _, result = self.invoke("revision-questions", dialogue=dialogue)

        # Then the revised question binds only the next revision, with the original deadline.
        evidence = root / "task"
        self.assertEqual(["plan", "report", "revise", "report", "revise", "report", "approve", "execute", "report"],
                         [row[0] for row in self.commands(root)])
        self.assertEqual([
            ("needs_decision", STARTING_REF, {"questions": [QUESTION]}),
            ("needs_decision", REVISED_REF, {"questions": ["What is the maximum Wallet balance?"]}),
        ], dialogue.events[:2])
        self.assertEqual(2, len(dialogue.deadlines))
        self.assertEqual(*dialogue.deadlines)
        self.assertEqual(REVISED_REF, json.loads((evidence / "questions-2.stdout.json").read_text())["ref"])
        self.assertEqual([CLARIFICATION, second],
                         json.loads((evidence / "revise-3.stdout.json").read_text())["instructions"])
        self.assertEqual("completed", result["workflow"]["stop"])
        self.assertEqual(f"{3:064x}", json.loads(result["handoff"])["ref"])

    def test_bad_revision_cannot_reach_approval_or_request_another_answer(self):
        # Given a revised task that fails its input binding, report, fresh review or planning.
        for mode, stop, uncertain in (
            ("revision-instructions", "error", True), ("revision-number", "error", True),
            ("revision-stale-ref", "error", True), ("revision-reused-reviewer", "error", False),
            ("revision-changed-receipt", "error", True), ("revision-no-output", "no-output", False),
            ("revision-preflight-stale", "error", False), ("revision-preflight-other", "error", False),
            ("revision-interrupted", "interrupted", True),
        ):
            with self.subTest(mode=mode):
                dialogue = RecordingDialogue(CLARIFICATION)

                # When the adapter evaluates the result and collects evidence.
                root, _, result = self.invoke(mode, dialogue=dialogue)

                # Then it records failure and issues no further effect.
                actions = [row[0] for row in self.commands(root)]
                self.assertEqual(["plan", "report", "revise"], actions[:3])
                self.assertTrue(all(action == "report" for action in actions[3:]))
                self.assertEqual([
                    ("needs_decision", STARTING_REF, {"questions": [QUESTION]}),
                    ("revision_failed", STARTING_REF, {}),
                ], dialogue.events)
                self.assertEqual(stop, result["workflow"]["stop"])
                self.assertEqual(uncertain, result["uncertain"])
                self.assertIsNone(result["binding"])
                if uncertain:
                    self.assertEqual([10], [call["input"] for call in result["sessions"]])

    def test_runner_block_needs_no_reviewer_before_the_first_call_or_after_clarification(self):
        # Given a budget stop before dispatch and an infeasible draft after a clarification.
        for mode, ref, count in (("budget-block", STARTING_REF, 0), ("revision-preflight", REVISED_REF, 2)):
            with self.subTest(mode=mode):
                dialogue = RecordingDialogue(CLARIFICATION)

                # When the private journal confirms the exact stop.
                root, _, result = self.invoke(mode, dialogue=dialogue, budget={"maxCalls": 1} if not count else None)

                # Then neither attempt requests approval or attributes the block to a reviewer.
                self.assertEqual(["plan", "report"] + (["revise", "report"] if count else []),
                                 [row[0] for row in self.commands(root)])
                self.assertEqual(("blocked", ref, {"starts": count}), dialogue.events[-1])
                self.assertEqual("blocked", result["workflow"]["stop"])
                self.assertEqual(count, len(result["sessions"]))
                self.assertIsNone(result["binding"])

    def test_wallet_detail_block_has_verified_step_and_reason_in_both_schedules(self):
        # Given both forms of the CLI verification constraint and a separate owner decision.
        for mode, parallel, kind in (("terra-blocked", 1, "guidance"), ("terra-blocked", 2, "assignment"),
                                     ("terra-owner", 2, "owner")):
            with self.subTest(parallelism=parallel, kind=kind):
                dialogue = RecordingDialogue()

                # When the private CLI report confirms the plan, reservations and stop.
                root, starter, result = self.invoke(mode, parallel, dialogue=dialogue)

                # Then it records the affected integration step without any approval, writer or commit.
                self.assertEqual(["plan", "report"], [row[0] for row in self.commands(root)])
                self.assertEqual(("blocked", STARTING_REF, {"starts": 3}), dialogue.events[-1])
                self.assertEqual("blocked", result["workflow"]["stop"])
                diagnosis = result["workflow"]["diagnosis"]
                self.assertEqual(kind, diagnosis["kind"])
                self.assertEqual(["integration"], diagnosis["steps"])
                self.assertIn("for step integration", diagnosis["reason"])
                self.assertEqual(["blocked"], [event[0] for event in dialogue.events])
                self.assertEqual(["planner", "detailPlanner", "detailPlanner"],
                                 [call["role"] for call in result["sessions"]])
                self.assertTrue(result["usage_complete"], result)
                self.assertIsNone(result["binding"])
                self.assertFalse(result["uncertain"])
                self.assertEqual(starter.base, capture(starter, root / "candidate")["revision"])

    def test_client_failure_or_conflicting_detail_evidence_cannot_be_a_verified_block(self):
        # Given a client failure or mismatched stage, reservation evidence or answer.
        for mode in ("terra-client-error", "terra-wrong-step", "terra-wrong-stop", "terra-missing-answer",
                     "terra-invalid-issue", "terra-missing-target", "terra-wrong-target", "terra-unsafe-target",
                     "terra-target-space", "terra-target-alias",
                     "terra-wrong-session", "terra-no-proof", "terra-forged-fallback", "terra-wrong-ref",
                     "terra-wrong-head", "terra-wrong-resource", "terra-wrong-base", "terra-mixed-invalid"):
            with self.subTest(mode=mode):
                root, _, result = self.invoke(mode, 2)

                # Then the evaluator keeps the error classification and withholds approval.
                self.assertEqual("error", result["workflow"]["stop"])
                self.assertNotIn("diagnosis", result["workflow"])
                self.assertTrue(all(row[0] in ("plan", "report") for row in self.commands(root)))
                self.assertIsNone(result["binding"])

    def test_incomplete_sibling_cannot_approve_past_a_guidance_stop(self):
        # Given separate incomplete detail and unresolved guidance from one reservation.
        root, _, result = self.invoke("terra-incomplete-guidance", 2)

        # Then the settled stop preserves both affected steps and never requests approval.
        self.assertEqual(["plan", "report"], [row[0] for row in self.commands(root)])
        self.assertEqual("blocked", result["workflow"]["stop"])
        self.assertEqual("guidance", result["workflow"]["diagnosis"]["kind"])
        self.assertEqual(["wallet", "integration"], result["workflow"]["diagnosis"]["steps"])
        self.assertIsNone(result["binding"])

    def test_single_planner_cannot_request_approval_with_a_missing_or_wrong_mode_receipt(self):
        # Given multi-step plans with one root planner and a reviewer.
        for mode, requested, verified in (
            ("single-reviewed", "single", True), ("single-wrong-mode", "detailed", False),
            ("single-no-map", "single", False), ("single-invalid-map", "single", False),
            ("single-missing-complete", "single", False), ("single-missing-refinement", "single", False),
            ("single-stale-scope", "single", False), ("single-stale-session", "single", False),
        ):
            with self.subTest(mode=mode, requested=requested):
                root, _, _ = self.invoke(mode, planning_mode=requested)
                self.assertEqual(verified, any(row[0] == "approve" for row in self.commands(root)))

    def test_revision_blocking_review_records_the_new_reference_without_approval(self):
        # Given a settled revision with a new reference and a blocking review.
        dialogue = RecordingDialogue(CLARIFICATION)

        # When collecting the revised report.
        root, _, result = self.invoke("revision-blocked", dialogue=dialogue)

        # Then approval is withheld and all planning calls are counted once.
        self.assertEqual(["plan", "report", "revise", "report"], [row[0] for row in self.commands(root)])
        self.assertEqual(("blocked", REVISED_REF, {"reviewer": "local-session-3", "starts": 3}), dialogue.events[-1])
        self.assertEqual("blocked", result["workflow"]["stop"])
        self.assertTrue(result["usage_complete"], result)
        self.assertEqual(3, len(result["sessions"]))
        self.assertIsNone(result["handoff"])

    def test_revised_approval_must_still_match_the_delegated_actor(self):
        # Given passing revised planning receipts and a conflicting approval actor.
        dialogue = RecordingDialogue(CLARIFICATION)

        # When the adapter compares the approval receipt.
        root, _, result = self.invoke("revision-approval", dialogue=dialogue)

        # Then the revision stays reviewed and execution is withheld.
        self.assertEqual(["plan", "report", "revise", "report", "approve", "report"],
                         [row[0] for row in self.commands(root)])
        self.assertEqual(["needs_decision", "ready_for_approval"], [event[0] for event in dialogue.events])
        self.assertEqual("error", result["workflow"]["stop"])
        self.assertIsNone(result["binding"])

    def test_dirty_input_and_expired_budget_prevent_dispatch(self):
        # Given a drifted starter or an expired deadline.
        for label, kwargs, stop in (
            ("drift", {"dirty_source": True}, "error"), ("expired", {"seconds": -1}, "timeout"),
        ):
            with self.subTest(label=label):
                # When the adapter checks whether planning may begin.
                root, _, result = self.invoke(label, **kwargs)

                # Then the local runner is never called.
                self.assertEqual(stop, result["workflow"]["stop"])
                self.assertEqual([], self.commands(root))
                self.assertFalse(result["uncertain"])

    def test_changed_runtime_prevents_the_next_effect(self):
        def changed_runtime():
            if self.commands(self.root / "ready-1"):
                raise ValueError("Frozen task runtime changed")

        root, _, result = self.invoke("ready", verify_runtime=changed_runtime)

        self.assertEqual(["plan"], [command[0] for command in self.commands(root)])
        self.assertIsNone(result["binding"])
        self.assertEqual("error", result["workflow"]["stop"])

    def test_execution_reserve_stop_preserves_the_staged_candidate_and_diagnoses_the_shortfall(self):
        # Given two approved steps with seven planning starts and six execution starts.
        root, starter, result = self.invoke("budget-stopped")
        # Then the second correction and fresh review need two calls, with one left under the cap.
        self.assertEqual("budget-exhausted", result["workflow"]["stop"], result["gaps"])
        self.assertEqual("correcting", result["workflow"]["stage"])
        self.assertEqual(1, result["workflow"]["corrections"])
        diagnosis = result["workflow"]["diagnosis"]
        self.assertEqual(("integration", "correcting", 13, 14, 2, 1), tuple(diagnosis[key] for key in (
            "step", "phase", "used", "limit", "minimumRemaining", "shortfall")))
        self.assertEqual(13, len(result["sessions"]))
        self.assertEqual(["plan", "report", "approve", "execute", "report"], [row[0] for row in self.commands(root)])
        captured = capture(result["binding"], root / "candidate")
        self.assertFalse(captured["clean"])
        self.assertEqual(1, captured["commits"])
        self.assertNotEqual(starter.base, captured["revision"])
        path = root / "candidate" / "src/main/java/desk/interfaces/Cli.java"
        self.assertTrue(path.read_text().endswith("// Wallet integration draft\n"))

    def test_execution_reserve_claim_with_unverified_evidence_stays_unverified(self):
        for mode in ("budget-text-only", "budget-evidence-only", "budget-arithmetic", "budget-generation",
                     "budget-count", "budget-stop-conflict", "budget-missing-report"):
            with self.subTest(mode=mode):
                _, _, result = self.invoke(mode)
                self.assertEqual("budget-unverified", result["workflow"]["stop"])
                self.assertNotIn("diagnosis", result["workflow"])
                self.assertTrue(any("execution call budget" in gap for gap in result["gaps"]))

    def test_execution_reserve_requires_the_approved_step_roles_and_committed_prefix(self):
        for mode in ("budget-wrong-cursor", "budget-missing-commit", "budget-wrong-role", "budget-wrong-step",
                     "budget-wrong-team"):
            with self.subTest(mode=mode):
                _, _, result = self.invoke(mode)
                self.assertEqual("budget-unverified", result["workflow"]["stop"])
                self.assertNotIn("diagnosis", result["workflow"])

    def test_execution_reserve_requires_settled_checks_and_successful_mandatory_roles(self):
        for mode in ("budget-unsettled-check", "budget-unrelated-check-settlement", "budget-unrelated-check-receipt",
                     "budget-mislabeled-model-error"):
            with self.subTest(mode=mode):
                _, _, result = self.invoke(mode)
                self.assertEqual("budget-unverified", result["workflow"]["stop"])
                self.assertNotIn("diagnosis", result["workflow"])

    def test_execution_reserve_accepts_recoverable_optional_draft_failures(self):
        _, _, result = self.invoke("budget-optional-draft-error", budget={"maxCalls": 16, "testDraft": True})
        self.assertEqual("budget-exhausted", result["workflow"]["stop"])
        failed = [session for session in result["sessions"] if session["error"]]
        self.assertEqual(["testDrafter", "testDrafter"], [session["role"] for session in failed])

    def test_failed_model_call_at_the_same_usage_keeps_its_own_stop_category(self):
        for mode, expected in (("budget-model-error", "error"), ("budget-model-timeout", "timeout"),
                               ("budget-model-output", "no-output")):
            with self.subTest(mode=mode):
                _, _, result = self.invoke(mode)
                self.assertEqual(13, len(result["sessions"]))
                self.assertEqual(expected, result["workflow"]["stop"])
                self.assertNotIn("diagnosis", result["workflow"])

    def test_reported_role_timeout_can_preserve_a_stopped_dirty_patch(self):
        # Given a model-call timeout with a settled reservation and a dirty linked worktree.
        # When accounting and capturing from the stopped task.
        root, starter, result = self.invoke("settled-timeout")
        captured = capture(result["binding"], root / "candidate")

        # Then it records the timeout and preserves the candidate and partial usage.
        self.assertEqual("timeout", result["workflow"]["stop"])
        self.assertEqual(1, result["workflow"]["corrections"])
        self.assertFalse(result["uncertain"])
        self.assertFalse(result["usage_complete"])
        self.assertEqual([10, 10, 10, None], [call["input"] for call in result["sessions"]])
        self.assertEqual("delivered", captured["state"])
        self.assertEqual(starter.base, captured["revision"])
        self.assertFalse(captured["clean"])

    def test_outer_timeout_never_freezes_when_detached_task_processes_may_continue(self):
        # Given execution that starts a detached process before the outer deadline.
        root = self.root / "outer-timeout-1"
        pid_file = root / "task" / "detached.pid"

        def stop_detached_fixture():
            if pid_file.exists():
                try:
                    os.kill(int(pid_file.read_text()), signal.SIGTERM)
                except ProcessLookupError:
                    pass

        self.addCleanup(stop_detached_fixture)

        # When the outer CLI times out and its cumulative report remains readable.
        _, _, result = self.invoke("outer-timeout", seconds=8)

        # Then task accounting is partial and no worktree binding or handoff is issued.
        os.kill(int(pid_file.read_text()), 0)
        self.assertEqual(["plan", "report", "approve", "execute", "report"], [row[0] for row in self.commands(root)])
        self.assertEqual("timeout", result["workflow"]["stop"])
        self.assertTrue(result["uncertain"])
        self.assertFalse(result["usage_complete"])
        self.assertEqual(2, len(result["sessions"]))
        self.assertIsNone(result["binding"])
        self.assertIsNone(result["handoff"])

    def test_unusable_plan_output_retains_its_call_and_stops_before_approval(self):
        # Given a planner launch with no usable output or usage.
        # When the adapter reads its saved checkpoint.
        root, _, result = self.invoke("no-output")

        # Then the evidence records the stopped launch once.
        self.assertEqual(["plan", "report"], [row[0] for row in self.commands(root)])
        self.assertEqual("no-output", result["workflow"]["stop"])
        self.assertEqual(1, len(result["sessions"]))
        self.assertIsNone(result["sessions"][0]["session"])
        self.assertFalse(result["usage_complete"])
        self.assertIsNone(result["binding"])

    def test_changed_task_target_cannot_bind_a_candidate(self):
        # Given a redirected worktree, changed branch, moved HEAD, or stale approval reference.
        for mode in ("redirect", "different-branch", "wrong-tip", "reported-ref", "execute-guidance", "report-guidance",
                     "unverified-suite", "unverified-review"):
            with self.subTest(mode=mode):
                # When the workflow reports completion.
                _, _, result = self.invoke(mode)

                # Then the adapter rejects the unverified candidate and handoff.
                self.assertIsNone(result["binding"])
                self.assertIsNone(result["handoff"])
                self.assertTrue(result["gaps"])

    def test_observed_setting_mismatches_and_repeated_usage_remain_visible(self):
        # Given reports with mismatched observations or duplicate session identifiers.
        # When normalizing the cumulative reports.
        _, _, mismatched = self.invoke("mismatch-observed")
        _, _, repeated = self.invoke("repeated-session")

        # Then actual settings remain distinct, and the same session's usage appears once.
        self.assertEqual({"model": "different-model", "effort": "high", "service_tier": "priority", "provider": None},
                         mismatched["sessions"][0]["observed"])
        self.assertEqual([10, 10, 10, None], [call["input"] for call in repeated["sessions"]])
        self.assertFalse(repeated["usage_complete"])
