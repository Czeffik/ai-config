"""Verify the reviewer handoff can be checked against the saved session."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from review_evidence import codex_actors, summarize_thread
from source_evidence import source_observation


class ReviewEvidenceTest(unittest.TestCase):
    def test_incomplete_or_corrupt_codex_turn_cannot_prove_absence_of_workers(self):
        # Given a started turn with a missing or unreadable event.
        with TemporaryDirectory() as temp:
            path = Path(temp) / "trace.jsonl"
            for tail in ("", 'broken\n{"type":"turn.completed"}\n', 'null\n'):
                path.write_text('{"type":"thread.started","thread_id":"test"}\n' + tail)
                # When assembling evidence, then reject the turn before reading local sessions.
                with self.assertRaises(ValueError):
                    codex_actors(path.parent)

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
            result = summarize_thread(path, "review", {"fi.txt": [passage]})["events"]
        self.assertEqual([0, 2, 3], [entry["time"] for entry in result])
        self.assertEqual(assignment, result[0]["spawn"]["assignment_excerpt"])
        self.assertEqual("cat sources/fi.txt", result[1]["command"])
        self.assertEqual([passage], result[1]["tool_result_contains"])
        self.assertEqual(["fi.txt"], result[1]["sources"])
        self.assertEqual("Confirmed both cited source records.", result[2]["message"])

    def test_listing_shared_text_and_distinct_records_are_not_interchangeable(self):
        # Given two records that share a sentence.
        records = {"fi.txt": ["Same.", "Original."], "sv.txt": ["Same.", "Translation."]}
        # When only names or common text are returned, then neither is a proven read.
        listing = source_observation("ls sources", "fi.txt\nsv.txt", records)
        self.assertEqual(["fi.txt", "sv.txt"], listing["source_listing"])
        self.assertNotIn("sources", listing)
        self.assertIsNone(source_observation("cat sources/fi.txt", "Same.", records))
        self.assertIsNone(source_observation("echo Original.", "Original.", records))
        self.assertIsNone(source_observation("printf '%s' Original.", "Original.", records))
        self.assertIsNone(source_observation("cat answer.txt", "Original.", records))
        self.assertIsNone(source_observation("cat sources/sv.txt", "Original.", records))
        # When both unique passages are returned, then each source is identified.
        reads = source_observation("cat sources/*", "Original.\nTranslation.", records)
        self.assertEqual(["fi.txt", "sv.txt"], reads["sources"])

    def test_skill_injection_is_visible_even_without_a_separate_read(self):
        # Given a participant who mentions the skill and a client that injects it.
        body = "A complete skill body."
        with TemporaryDirectory() as temp:
            path = Path(temp) / "session.jsonl"
            for content, expected in [("Use $research-topic.", False), (f"Skill\n{body}", True)]:
                # When summarizing the session, then only the full body establishes loading.
                data = {"type": "message", "role": "user", "content": [{"text": content}]}
                path.write_text(json.dumps({"timestamp": 1, "type": "response_item", "payload": data}))
                evidence = summarize_thread(path, None, {}, body)
                self.assertEqual(expected, evidence["skill_loaded"])
                self.assertFalse(evidence["used_tools"])
