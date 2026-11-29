"""Verify the reviewer handoff can be checked against the saved session."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from review_evidence import summarize_thread


class ReviewEvidenceTest(unittest.TestCase):
    def test_reviewer_assignment_source_read_and_string_feedback_are_visible_in_order(self):
        assignment = "Check this draft: the library recorded 48 pickups. See both source records."
        passage = "The library recorded 48 pickups."
        events = [
            {"type": "function_call", "name": "spawn_agent",
             "arguments": json.dumps({"task_name": "review", "message": assignment, "fork_turns": "none"})},
            {"type": "function_call", "name": "exec_command", "call_id": "read",
             "arguments": "cat sources/fi.txt"},
            {"type": "function_call_output", "call_id": "read", "output": passage},
            {"type": "agent_message", "author": "review", "recipient": "root",
             "content": "Confirmed both cited source records."},
        ]
        with TemporaryDirectory() as temp:
            path = Path(temp) / "session.jsonl"
            path.write_text("".join(json.dumps({"timestamp": i, "type": "response_item", "payload": event}) + "\n"
                                    for i, event in enumerate(events)))
            result = summarize_thread(path, "review", [passage])
        self.assertEqual([0, 2, 3], [entry["time"] for entry in result])
        self.assertEqual(assignment, result[0]["spawn"]["assignment_excerpt"])
        self.assertEqual("cat sources/fi.txt", result[1]["command"])
        self.assertEqual([passage], result[1]["tool_result_contains"])
        self.assertEqual("Confirmed both cited source records.", result[2]["message"])
