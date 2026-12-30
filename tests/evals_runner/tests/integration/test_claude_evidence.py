"""Verify Claude workflow evidence using local stream-json traces."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from infrastructure.claude_evidence import claude_actors
from infrastructure.artifacts import file_digest, fixture_sha256
from infrastructure.grading import grading_output, rubric
from infrastructure.run import save_grading_inputs


def assistant(*blocks, parent=None, model="lead"):
    return {"type": "assistant", "parent_tool_use_id": parent,
            "message": {"model": model, "content": list(blocks)}}


def call(key, name, **args):
    return {"type": "tool_use", "id": key, "name": name, "input": args}


def returned(key, content, parent=None, error=False):
    return {"type": "user", "parent_tool_use_id": parent, "message": {"content": [
        {"type": "tool_result", "tool_use_id": key, "content": content, "is_error": error}]}}


class ClaudeEvidenceTest(unittest.TestCase):
    result = {"type": "result", "subtype": "success", "result": "Final answer"}
    metadata = {"case": "narrow", "client_kind": "claude", "provider": "anthropic",
                "requested_model": "alias", "requested_effort": "high"}

    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        sources = self.directory / "project/sources"
        sources.mkdir(parents=True)
        (sources / "fi.txt").write_text("The pilot recorded 48 pickups.")
        (sources / "sv.txt").write_text("This is a translation.")
        skill = self.directory / "project/skills/research-topic/SKILL.md"
        skill.parent.mkdir(parents=True)
        skill.write_text("---\nname: research-topic\n---\nRead the original records.")

    def save_trace(self, *events):
        (self.directory / "trace.jsonl").write_text("".join(json.dumps(e) + "\n" for e in events))

    def actors(self, *events):
        self.save_trace(*events)
        return claude_actors(self.directory, self.metadata)

    def test_grading_evidence_distinguishes_requested_settings_from_coordinator_observations(self):
        # Given a saved Claude run with a successful direct read.
        (self.directory / "answer.txt").write_text(self.result["result"])
        self.save_trace(assistant(call("r", "Read", file_path="sources/fi.txt")),
                        returned("r", "The pilot recorded 48 pickups."), self.result)
        prompt = self.directory / "prompt.txt"
        prompt.write_text("Read the record.")
        metadata = self.metadata | {"rubric": rubric("narrow"), "exit_code": 0,
                                    "started_at_utc": "2026-12-30T12:00:00+00:00",
                                    "sha256": {"prompt.txt": file_digest(prompt)},
                                    "fixture_sha256": fixture_sha256(self.directory)}
        metadata["grading"] = save_grading_inputs(self.directory, metadata)
        (self.directory / "run.json").write_text(json.dumps(metadata))
        # When the grading entry point displays evidence.
        report = grading_output(self.directory, template=False, show_evidence=True)
        # Then it exposes the actual model and source without copying the requested effort.
        self.assertNotIn("evidence_error", report)
        coordinator, = report["actors"]
        self.assertEqual(("alias", "high"), (report["model"], report["effort"]))
        self.assertEqual(("anthropic", "lead", None),
                         (coordinator["provider"], coordinator["model"], coordinator["effort"]))
        self.assertEqual(["fi.txt"], coordinator["events"][0]["sources"])

    def test_matched_agent_results_and_reads_belong_to_their_actual_participants(self):
        # Given two concurrent workers and a note that repeats a passage verbatim.
        note = "The pilot recorded 48 pickups. See fi.txt:1."
        worker = call("a", "Agent", description="Finnish researcher", prompt="Check fi.txt.",
                      model="haiku", effort="high")
        # When Claude returns their results in reverse order.
        root, first, second = self.actors(
            assistant(call("s", "Skill", skill="research-topic")),
            returned("s", "Launching skill: research-topic"),
            assistant(worker, call("b", "Task", description="Swedish researcher")),
            assistant(call("read", "Read", file_path="sources/fi.txt"), parent="a", model="worker-v2"),
            assistant(call("grep", "Grep", pattern="translation"), parent="b", model="worker-v3"),
            returned("grep", "This is a translation.", parent="b"),
            returned("b", "See sv.txt:1."),
            returned("read", [{"type": "text", "text": "1→The pilot recorded 48 pickups."}], parent="a"),
            returned("a", [{"type": "text", "text": note}]), self.result)
        # Then the root only receives notes, and each worker has its own source read and result.
        self.assertTrue(root["skill_loaded"])
        self.assertTrue(root["used_tools"])
        self.assertEqual(["root", "a", "b"], [a["role"] for a in (root, first, second)])
        self.assertEqual(["lead", "worker-v2", "worker-v3"], [a["model"] for a in (root, first, second)])
        self.assertEqual([3, 3, 10], [event["time"] for event in root["events"]])
        self.assertTrue(root["events"][-1]["final_answer"])
        self.assertEqual(["fi.txt"], first["events"][0]["sources"])
        self.assertEqual(["sv.txt"], second["events"][0]["sources"])
        self.assertEqual({"time": 9, "final_answer": note, "delivered_to_root": True}, first["events"][1])
        self.assertEqual({"time": 7, "final_answer": "See sv.txt:1.", "delivered_to_root": True}, second["events"][1])
        # And requested model and effort are preserved independently of observed settings.
        self.assertEqual({"task_name": "a", "model": "haiku", "reasoning_effort": "high",
                          "description": "Finnish researcher", "assignment_excerpt": "Check fi.txt."},
                         root["events"][0]["spawn"])
        self.assertIsNone(root["effort"])
        self.assertIsNone(first["effort"])

    def test_failed_calls_and_discovery_do_not_prove_skill_use_or_source_reads(self):
        # Given a failed skill invocation, failed read, and a successful directory listing.
        calls = assistant(call("s", "Skill", skill="research-topic"), call("r", "Read", file_path="fi.txt"),
                          call("g", "Glob", pattern="sources/*.txt"))
        # When the error messages quote actual text.
        root, = self.actors(calls, returned("s", "Read the original records.", error=True),
                            returned("r", "This is a translation.", error=True),
                            returned("g", "sources/fi.txt\nsources/sv.txt"), self.result)
        # Then only discovery is established.
        self.assertFalse(root["skill_loaded"])
        self.assertEqual(["fi.txt", "sv.txt"], root["events"][0]["source_listing"])
        self.assertFalse(any("sources" in event for event in root["events"]))

    def test_search_outside_the_collection_cannot_confirm_a_record_read(self):
        # Given an unrelated file with the same name and contents.
        calls = assistant(call("g", "Grep", pattern="pickups", path="notes/fi.txt"),
                          call("r", "Read", file_path="notes/fi.txt"))
        # When both return the expected text, then neither is a source read.
        text = "The pilot recorded 48 pickups."
        root, = self.actors(calls, returned("g", text), returned("r", text), self.result)
        self.assertEqual([{"time": 4, "final_answer": True}], root["events"])

    def test_source_read_follows_symlinks_before_checking_the_target(self):
        # A link to a source counts, but a link to an unrelated file does not.
        project = self.directory / "project"
        (project / "aliases").mkdir()
        (project / "aliases/fi.txt").symlink_to(project / "sources/fi.txt")
        (project / "notes").mkdir()
        (project / "notes/copy.txt").write_text("The pilot recorded 48 pickups.")
        (project / "notes/fi.txt").symlink_to(project / "notes/copy.txt")
        root, = self.actors(
            assistant(call("inside", "Read", file_path="aliases/fi.txt"),
                      call("outside", "Read", file_path="notes/fi.txt")),
            returned("inside", "The pilot recorded 48 pickups."),
            returned("outside", "The pilot recorded 48 pickups."), self.result)
        self.assertEqual([["fi.txt"]], [e["sources"] for e in root["events"] if "sources" in e])

    def test_injected_skill_body_is_distinct_from_a_prompt_mention(self):
        # Given a direct reply with no tools.
        reply = assistant({"type": "text", "text": "Final answer"})
        for content, loaded in [("/research-topic", False), ("Skill\nRead the original records.", True)]:
            with self.subTest(content=content):
                # When a user message contains the invocation or the full body.
                root, = self.actors({"type": "user", "message": {"content": content}}, reply, self.result)
                # Then only the body demonstrates loading.
                self.assertEqual(loaded, root["skill_loaded"])
                self.assertFalse(root["used_tools"])

    def test_denied_and_background_launches_do_not_supply_worker_feedback(self):
        # Given two launch attempts, one denied and the other delegated to the background.
        launches = assistant(call("denied", "Agent"), call("later", "Agent", run_in_background=True))
        # When only the launch results are visible.
        root, worker = self.actors(launches, returned("denied", "Rejected", error=True),
                                   returned("later", "Started"), self.result)
        # Then the denied launch does not count as a participant or the background receipt as a reply.
        self.assertEqual("later", worker["role"])
        self.assertEqual([], worker["events"])
        self.assertEqual(["denied", "later"], [e["spawn"]["task_name"] for e in root["events"] if "spawn" in e])

    def test_requested_aliases_and_synthetic_messages_cannot_supply_missing_effective_models(self):
        # Given model changes, an unobserved worker and no recorded final reply from a second worker.
        agents = assistant(call("a", "Agent", model="haiku"), call("b", "Agent", model="sonnet"))
        # When only the second worker emits an assistant event with a synthetic model.
        root, first, second = self.actors(agents, returned("a", "Worker note"),
                                          assistant(parent="b", model="<synthetic>"),
                                          assistant(model="new-lead"), self.result)
        # Then no unique actual model or unobserved child activity is inferred.
        self.assertEqual(["lead", "new-lead"], root["models"])
        self.assertTrue(all(actor["model"] is None for actor in (root, first, second)))
        self.assertIsNone(first["used_tools"])
        self.assertEqual([], second["events"])

    def test_incomplete_or_unlinked_traces_cannot_establish_direct_execution(self):
        # Given missing, failed, malformed or misattributed events.
        read = assistant(call("r", "Read", file_path="fi.txt"))
        invalid = [[self.result], [assistant()], [assistant(), self.result, assistant()],
                   [assistant(), {"type": "result", "subtype": "error"}],
                   [assistant(), dict(self.result, result="")], [assistant({}), self.result],
                   [assistant(), {"type": "assistant"}, self.result], [read, self.result],
                   [read, read, self.result], [read, returned("r", {}), self.result],
                   [assistant(parent="unknown"), self.result], [assistant(), returned("r", "text"), self.result],
                   [assistant(call("a", "Agent")), read, returned("r", "text", parent="a"), self.result]]
        for events in invalid:
            with self.subTest(events=events):
                # When extracting the actors, then invalid evidence is rejected.
                with self.assertRaises(ValueError):
                    self.actors(*events)
