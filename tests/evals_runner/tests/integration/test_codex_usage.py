"""Reconcile per-response usage against a controlled trace and linked Codex sessions."""

import json
from pathlib import Path
import tempfile
import unittest

from fixtures.wallet_codex_stub import USAGE, record_sessions
from infrastructure.experiment_codex import sessions


MODEL = "gpt-6-luna"
EFFORT = "low"
CHILD_ROLE = "/root/reviewer"


class CodexUsage(unittest.TestCase):
    def setUp(self):
        self.directory = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.home = self.directory / "codex"
        self.home.mkdir()
        self.root_id, self.child_id = record_sessions(self.home, MODEL, EFFORT, "default",
                                                      child_role=CHILD_ROLE, complete=True)
        self.trace = [{"type": "thread.started", "thread_id": self.root_id},
                      {"item": {"receiver_thread_ids": [self.child_id]}},
                      {"type": "turn.completed", "usage": USAGE}]

    def collect(self):
        (self.directory / "trace.jsonl").write_text("".join(json.dumps(event) + "\n" for event in self.trace))
        return sessions(self.directory, self.home, "planning", 1.25)

    def rollout_path(self, thread_id):
        return self.home / "sessions" / f"rollout-{thread_id}.jsonl"

    def append_spawn(self, output):
        launch = {"type": "function_call", "name": "spawn_agent", "call_id": "extra-spawn"}
        receipt = {"type": "function_call_output", "call_id": "extra-spawn", "output": output}
        with self.rollout_path(self.root_id).open("a") as stream:
            for entry in (launch, receipt):
                stream.write(json.dumps({"type": "response_item", "payload": entry}) + "\n")

    def test_confidently_linked_rollouts_account_for_both_roles(self):
        # Given measured root and linked child usage, when collecting then both roles retain their counters.
        rows, complete = self.collect()
        self.assertTrue(complete)
        self.assertEqual([self.root_id, self.child_id], [row["session"] for row in rows])
        self.assertEqual(["root", CHILD_ROLE], [row["role"] for row in rows])
        self.assertEqual([1.25, None], [row["seconds"] for row in rows])
        for row in rows:
            self.assertEqual({"model": MODEL, "effort": EFFORT, "provider": "openai", "service_tier": "standard"},
                             row["observed"])
            self.assertIsNone(row["error"])
            self.assertEqual((1, 100, 20, 10, 2), tuple(row[key] for key in
                                                       ("responses", "input", "cached_input", "output", "reasoning")))

    def test_unlinked_child_identified_in_the_trace_makes_accounting_incomplete(self):
        # Given a trace that also references a child absent from the linked database tree.
        self.trace[1]["item"]["receiver_thread_ids"].append("missing-child")

        # When collecting, then preserve the observed root identity and signal incomplete counters.
        rows, complete = self.collect()
        self.assertFalse(complete)
        root, = rows
        self.assertEqual(self.root_id, root["session"])
        self.assertEqual(MODEL, root["observed"]["model"])
        self.assertEqual("Incomplete session accounting", root["error"])
        self.assertIsNone(root["input"])

    def test_confirmed_spawn_in_the_rollout_requires_a_linked_child(self):
        # Given the rollout alone confirms another child launch.
        self.append_spawn(json.dumps({"task_name": "/root/missing"}))

        # When collecting, then the unlinked child prevents a complete team measurement.
        rows, complete = self.collect()
        self.assertFalse(complete)
        root, = rows
        self.assertEqual("Incomplete session accounting", root["error"])
        self.assertIsNone(root["input"])

    def test_rejected_spawn_preserves_complete_counters_for_actual_sessions(self):
        # Given a separate extra spawn attempt rejected by the client.
        self.append_spawn("agent thread limit reached")

        # When collecting, then accounting remains complete for the actual root and child.
        rows, complete = self.collect()
        self.assertTrue(complete)
        self.assertEqual([self.root_id, self.child_id], [row["session"] for row in rows])
        self.assertEqual(200, sum(row["input"] for row in rows))
        self.assertEqual(40, sum(row["cached_input"] for row in rows))

    def test_missing_linked_rollout_preserves_root_and_marks_child_usage_unavailable(self):
        # Given a linked child whose usage file has disappeared.
        self.rollout_path(self.child_id).unlink()

        # When collecting, then root counters survive and the child's row carries the accounting gap.
        rows, complete = self.collect()
        self.assertFalse(complete)
        root, child = rows
        self.assertIsNone(root["error"])
        self.assertEqual(100, root["input"])
        self.assertEqual(self.child_id, child["session"])
        self.assertEqual("Incomplete session accounting", child["error"])
        self.assertIsNone(child["input"])
