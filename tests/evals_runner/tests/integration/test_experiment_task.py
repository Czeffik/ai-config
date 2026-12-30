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
from infrastructure.participant import isolated_home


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

    def invoke(self, mode, parallelism=1, seconds=30, *, dirty_source=False, verify_runtime=lambda: None):
        root = self.root / f"{mode}-{parallelism}"
        binding = prepare(root, linked=False)
        if dirty_source:
            (binding.project / "README.md").write_text("Drifted starter\n")
        with isolated_home(None) as env:
            result = run_task(root, binding, self.plan(parallelism), {**env, "TASK_STUB_MODE": mode},
                              time.monotonic() + seconds, runner=self.runner, verify_runtime=verify_runtime)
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
