"""Reconcile private client counters with the assignment roster."""
import json
from pathlib import Path
import tempfile
import unittest

from integration.test_delivery_team import Session
from infrastructure.shuttle_export import client_export


class LinkedUsage(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name)
        self.session = Session(self.directory)
        self.session.add("reviewer", "review-model")
        self.roster = [dict(id="root", attempt="a", role="coordinator", seconds=42),
                       dict(id="reviewer", attempt="b", role="plan-review", seconds=20)]

    def export(self):
        return client_export(self.session.home, [self.session.trace], self.roster, {"run": "example"})

    def test_extracts_each_thread_once_without_copying_messages_or_making_up_charges(self):
        # given
        self.session.event("root", {"type": "message", "content": "private text"})
        # when
        result = self.export()
        # then
        self.assertNotIn("private text", json.dumps(result))
        self.assertEqual(len(result["sessions"]), 2)
        reviewer = result["sessions"][1]
        self.assertEqual(reviewer["observed"], {"model": "review-model", "effort": "medium"})
        self.assertEqual(reviewer["responses"][0]["input"], 30)
        self.assertIsNone(reviewer["responses"][0]["reasoning"])
        self.assertNotIn("charge_usd", reviewer)

    def test_missing_roster_mixed_effort_or_disputed_totals_stop_export(self):
        # given / when / then
        self.roster.pop()
        with self.assertRaises(ValueError):
            self.export()
        self.roster.append(dict(id="reviewer", attempt="b", role="plan-review", seconds=20))
        path = self.session.home / "reviewer.jsonl"
        initial = path.read_text()
        for changed in [initial.replace("medium", "high"), initial.replace('"input_tokens": 30', '"input_tokens": 40', 1)]:
            # when / then
            path.write_text(changed)
            with self.assertRaises(ValueError):
                self.export()
