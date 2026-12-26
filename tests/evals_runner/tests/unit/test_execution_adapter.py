"""Exercise the bounded local execution adapter through a real subprocess."""
import runpy
import sys
import tempfile
import os
from unittest import mock
import unittest
from pathlib import Path

from infrastructure.legacy_runtime import verified_file

ROOT = Path(__file__).resolve().parents[4]
execute = runpy.run_path(str(verified_file("skills/deliver-task/execution.py")))["execute_stub"]
STUB = ROOT / "tests/evals_runner/tests/fixtures/execution_stub.py"
CARDS = {
    "A": {"id": "A", "task": "implement refunds", "depends_on": []},
    "B": {"id": "B", "task": "record history", "depends_on": ["A"]},
    "C": {"id": "C", "task": "independent work", "depends_on": []},
}


class ExecutionAdapter(unittest.TestCase):
    def run_stub(self, mode):
        with tempfile.TemporaryDirectory() as work:
            return execute(client=[sys.executable, str(STUB), mode],
                           card=CARDS["A"],
                           required_inputs={"decision": "approved"}, working_directory=work,
                           role="implementer", timeout_seconds=0.5, max_output_bytes=4096)

    def test_success_and_blocker_capture_only_selected_inputs(self):
        # Given one card from A (refunds), B (history after A), and independent C.
        for mode, outcome in [("success", "diff"), ("blocker", "blocker")]:
            # When the local client returns a terminal outcome.
            result = self.run_stub(mode)
            # Then the observation contains exactly the selected work and metadata.
            self.assertEqual(outcome, result["outcome"])
            self.assertEqual({"card", "required_inputs", "working_directory", "role"}, set(result["result"]))
            self.assertEqual("A", result["result"]["card"]["id"])
            self.assertEqual("stub", result["model"])
            self.assertEqual(0, result["cost"])
            self.assertTrue(result["started_at"])

    def test_failures_and_limits_never_count_as_completion(self):
        # Given clients that fail, omit output, hang, or exceed the output limit.
        for mode in ("crash", "missing", "hang", "large", "list", "object"):
            with self.subTest(mode=mode):
                # When the adapter invokes the client.
                result = self.run_stub(mode)
                # Then it exits and does not invent a completed result.
                self.assertEqual("unknown", result["outcome"])
                self.assertIsNone(result["result"])

    def test_process_group_must_be_observed_gone_before_reporting_zero(self):
        original = os.killpg
        def group_still_exists(pid, sig):
            if sig == 0:
                return None
            return original(pid, sig)
        with mock.patch.object(os, "killpg", side_effect=group_still_exists):
            result = self.run_stub("success")
        self.assertEqual("diff", result["outcome"])
        self.assertIsNone(result["active_sessions"])
        self.assertEqual(0, self.run_stub("success")["active_sessions"])

    def test_limits_must_be_positive_before_launch(self):
        # Given an invalid explicit limit.
        # When invoking the adapter, then it rejects the request before launch.
        with self.assertRaises(ValueError):
            execute(client=["not-a-client"], card={}, required_inputs={}, working_directory=".",
                    role="implementer", timeout_seconds=0, max_output_bytes=1)

    def test_nonfinite_limits_are_rejected(self):
        for value in (float("nan"), float("inf"), float("-inf")):
            for field in ("timeout_seconds", "max_output_bytes"):
                args = dict(client=["not-a-client"], card={}, required_inputs={},
                            working_directory=".", role="implementer",
                            timeout_seconds=1, max_output_bytes=1)
                args[field] = value
                with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                    execute(**args)
