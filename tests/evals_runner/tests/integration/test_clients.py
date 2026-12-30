"""Exercise both eval CLI integrations against local protocol fixtures."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from infrastructure.artifacts import REPO, RUNNER
from infrastructure.fact_inputs import answer_key
from infrastructure.grading import grade_run, grading_output
from infrastructure.artifacts import fixture_sha256


FAKE_CLI = '''#!/usr/bin/env python3
import json
from pathlib import Path
import sys

(Path(__file__).parent / "client-started").touch()
if sys.argv[1:] == ["--version"]:
    print("fixture 1.0")
    sys.exit()
root = Path.cwd().parent
(root / "received.json").write_text(json.dumps({"args": sys.argv[1:], "prompt": sys.stdin.read()}))
events_path = Path(__file__).parent / "events.json"
for event in json.loads(events_path.read_text()):
    print(json.dumps(event))
if "-o" in sys.argv:
    Path(sys.argv[sys.argv.index("-o") + 1]).write_text("stub answer")
'''


class ClientProtocols(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.temp = Path(folder.name)
        for client in ("codex", "claude"):
            executable = self.temp / client
            executable.write_text(FAKE_CLI)
            executable.chmod(0o700)
        self.run_dir = self.temp / "run"
        self.args = ["--effort", "high", "--run-dir", str(self.run_dir)]
        self.config = json.loads((REPO / "config/models.json").read_text())

    def invoke(self, client_args, events):
        (self.temp / "events.json").write_text(json.dumps(events))
        env = dict(os.environ, PATH=str(self.temp) + os.pathsep + os.environ["PATH"])
        return subprocess.run([sys.executable, str(RUNNER / "run.py"), "--live", *client_args, *self.args],
                              capture_output=True, text=True, env=env)

    def invoke_matrix(self, *args):
        (self.temp / "events.json").write_text("[]")
        env = dict(os.environ, PATH=str(self.temp) + os.pathsep + os.environ["PATH"], TMPDIR=str(self.temp))
        command = [sys.executable, str(RUNNER / "matrix.py"), "--results-dir", str(self.temp / "results"), *args]
        return subprocess.run(command, capture_output=True, text=True, env=env)

    def test_saved_evidence_grades_offline_without_an_assessment_or_client(self):
        # Given a client using its default effort and returning exactly supported findings.
        self.args = ["--run-dir", str(self.run_dir)]
        answer = json.dumps(answer_key("extraction")["fields"])
        events = [{"type": "assistant", "message": {"model": "reader", "content": []}},
                  {"type": "result", "subtype": "success", "result": answer}]
        # When the runner captures the trace and the client becomes unavailable.
        result = self.invoke(["extraction", "--provider", "anthropic", "--model", "reader"], events)
        self.assertEqual(0, result.returncode, result.stderr)
        (self.temp / "claude").unlink()
        # Then all applicable checks pass repeatedly without an assessor.
        grade = grade_run(self.run_dir)
        self.assertEqual("pass", grade["status"])
        self.assertEqual(grade, grade_run(self.run_dir))
        self.assertEqual({"automatic"}, {s["method"] for s in grade["criteria"].values()})
        self.assertEqual({}, grading_output(self.run_dir, True, False))
        self.assertEqual("reader", grading_output(self.run_dir, False, True)["actors"][0]["model"])
        self.assertFalse((self.run_dir / "assessment.json").exists())
        # When recorded evidence changes, then refuse to report an obsolete grade.
        for name in ("trace.jsonl", "observations.json", "answer.txt"):
            path = self.run_dir / name
            original = path.read_text()
            path.write_text(original + "\n")
            with self.assertRaisesRegex(ValueError, "changed"):
                grade_run(self.run_dir)
            path.write_text(original)
        (self.run_dir / "project/sources/new.txt").write_text("Added later.")
        with self.assertRaisesRegex(ValueError, "input changed"):
            grade_run(self.run_dir)

    def test_openai_preset_runs_all_ten_conditions(self):
        models = {"gpt-6.2-astra", "gpt-6.2-sol", "gpt-6-astra", "gpt-6.1-terra", "gpt-6-luna"}
        expected = {(model, condition) for model in models for condition in ("present", "absent")}
        result = self.invoke_matrix("--live", "--preset", "openai-routing")
        self.assertEqual(0, result.returncode, result.stderr)
        snapshot, = (self.temp / "results").iterdir()
        rows = [trial["summary"] for trial in json.loads((snapshot / "details.json").read_text())]
        self.assertEqual(10, len(rows))
        self.assertEqual(expected, {(r["requested_model"], r["recommendation"]) for r in rows})
        self.assertEqual({("routing", "openai", "medium")}, {
            (r["case"], r["provider"], r["requested_effort"]) for r in rows
        })

    def test_preset_requires_live_and_rejects_conflicting_dimensions_before_launch(self):
        for options in ([], ["--live", "--model", "other"], ["--live", "--scenario", "review"],
                        ["--live", "--provider", "anthropic"]):
            with self.subTest(options=options):
                result = self.invoke_matrix("--preset", "openai-routing", *options)
                self.assertEqual(2, result.returncode, result.stderr)
        self.assertFalse((self.temp / "results").exists())
        self.assertEqual([], list(self.temp.glob("research-matrix-*")))

    def test_codex_dispatches_named_provider_and_removes_only_its_recommendation(self):
        # Given a second Responses provider with its own routing recommendation.
        provider = "fixture"
        self.config["providers"][provider] = {"advanced": "test-worker", "standard": "test-worker"}
        self.config["efforts"][provider] = {"codex": {"high": "fixture-high"}}
        recommendations = self.config["skills"]["research-topic"]["recommendations"]
        recommendations[provider] = dict(recommendations["openai"])
        settings = self.temp / "settings.json"
        settings.write_text(json.dumps(self.config))
        usage = {"input_tokens": 90}

        # When the absent arm runs at high effort.
        result = self.invoke(["routing", "--provider", provider, "--model", "test-lead",
                              "--models-config", str(settings), "--recommendation", "absent"],
                             [{"type": "turn.completed", "usage": usage}])

        # Then Codex receives the actual provider ID and the same root and child effort.
        self.assertEqual(result.returncode, 0, result.stderr)
        request = json.loads((self.run_dir / "received.json").read_text())
        self.assertIn('model_provider="fixture"', request["args"])
        self.assertIn('model_reasoning_effort="fixture-high"', request["args"])
        self.assertIn("high reasoning effort.", request["prompt"])
        self.assertIn("configuration is fixture.", request["prompt"])
        observed = json.loads((self.run_dir / "run.json").read_text())
        self.assertEqual(observed["reported_turn_usage"], [usage])
        self.assertEqual(observed["requested_child_effort"], "high")
        self.assertEqual(observed["client_effort"], "fixture-high")

        # And changing the copied fixture leaves the source settings and other provider intact.
        copied = json.loads((self.run_dir / "project/config/models.json").read_text())
        self.assertNotIn(provider, copied["skills"]["research-topic"]["recommendations"])
        self.assertIn("openai", copied["skills"]["research-topic"]["recommendations"])
        self.assertEqual(json.loads(settings.read_text()), self.config)

    def test_matrix_runs_two_unpaired_scenarios_with_an_independent_child_effort(self):
        # Given a participant that uses the provider default for its starting model.
        results = self.temp / "results"
        # When two distinct scenarios run with a fixed effort for applicable child roles.
        result = self.invoke_matrix("--live", "--model", "test", "--scenario", "extraction",
                                    "--scenario", "cost", "--effort", "default", "--child-effort", "low")
        self.assertEqual(0, result.returncode, result.stderr)
        # Then each case runs once, with English output required in the saved rubric.
        snapshot, = results.iterdir()
        trials = json.loads((snapshot / "details.json").read_text())
        self.assertEqual(["cost", "extraction"], [t["summary"]["case"] for t in trials])
        self.assertEqual(["low", None], [t["requested_child_effort"] for t in trials])
        raw, = self.temp.glob("research-matrix-*")
        for directory in raw.iterdir():
            request = json.loads((directory / "received.json").read_text())
            self.assertFalse(any("model_reasoning_effort" in arg for arg in request["args"]))
            meta = json.loads((directory / "run.json").read_text())
            self.assertEqual("default", meta["requested_effort"])
            self.assertIn("answer is in English", meta["rubric"]["findings"])
            if meta["case"] == "cost":
                self.assertIn("low reasoning effort", request["prompt"])

    def test_solo_and_topic_runs_isolate_delegation_on_the_same_brief(self):
        # Given one coordinator and the default research configuration.
        # When the matrix runs both variants against the local client.
        result = self.invoke_matrix("--live", "--model", "test", "--scenario", "topics", "--scenario", "solo")
        self.assertEqual(0, result.returncode, result.stderr)
        raw, = self.temp.glob("research-matrix-*")
        team, solo = raw / "001-topics", raw / "002-solo"

        # Then the prompts differ only by the explicit request for separate researchers.
        brief, schema = (solo / "prompt.txt").read_text().split("\n\n", 1)
        team_brief, team_schema = (team / "prompt.txt").read_text().split("\n\n", 1)
        self.assertEqual(brief + " Use a separate researcher for each topic.", team_brief)
        self.assertEqual(schema, team_schema)
        self.assertIn("Keep the coordinator model and effort selected at launch.", schema)
        first, second = [json.loads((run / "run.json").read_text()) for run in (team, solo)]
        for meta in (first, second):
            del meta["sha256"]["prompt.txt"]
        self.assertEqual(first["sha256"], second["sha256"])
        self.assertEqual({"sources/exports.txt", "sources/visits.txt"},
                         {key for key in first["sha256"] if key.startswith("sources/")})

        # And both require the same findings with different assignment evidence.
        self.assertEqual(first["rubric"]["findings"], second["rubric"]["findings"])
        self.assertNotEqual(first["rubric"]["researchers"], second["rubric"]["researchers"])
        self.assertNotIn("review", first["rubric"])
        self.assertNotIn("review", second["rubric"])

    def test_claude_keeps_actual_child_and_root_models_and_inclusive_cost(self):
        # Given a dispatch with a model alias, observed model IDs and a per-model price breakdown.
        models = {m: {"costBasis": "list", "costUSD": price}
                  for m, price in [("lead-v1", 0.2), ("worker-v2", 0.1)]}
        call = {"type": "tool_use", "id": "tool-1", "name": "Agent",
                "input": {"description": "Finnish researcher", "model": "haiku", "effort": "high"}}
        events = [{"type": "assistant", "parent_tool_use_id": None,
                   "message": {"model": "lead-v1", "content": [call]}},
                  {"type": "assistant", "parent_tool_use_id": "tool-1",
                   "message": {"model": "worker-v2", "content": []}},
                  {"type": "result", "subtype": "success", "result": "English report",
                   "total_cost_usd": 0.3, "modelUsage": models, "usage": {"input_tokens": 40}}]

        # When Claude Code runs a cost case in its own read-only tool configuration.
        result = self.invoke(["cost", "--provider", "anthropic", "--model", "lead-v1"], events)

        # Then the agent can discover the skill, receive the same prompt, and return an answer.
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.run_dir / "project/.claude/skills/research-topic/SKILL.md").is_file())
        request = json.loads((self.run_dir / "received.json").read_text())
        self.assertIn("/research-topic", request["prompt"])
        tools = request["args"][request["args"].index("--tools") + 1]
        self.assertEqual(set(tools.split(",")), {"Read", "Glob", "Grep", "Agent", "Skill"})
        self.assertEqual((self.run_dir / "answer.txt").read_text(), "English report")

        # And cost uses the final cumulative estimate, while actual model evidence stays per agent.
        observed = json.loads((self.run_dir / "run.json").read_text())
        self.assertEqual(observed["effective_root_model"], "lead-v1")
        self.assertEqual(observed["observed_agents"][0]["models"], ["worker-v2"])
        self.assertEqual(observed["observed_agents"][0]["requested_model"], "haiku")
        self.assertEqual(observed["reported_total_cost_usd"], "0.3")
        self.assertEqual(observed["reported_model_usage"], models)

    def test_unknown_price_during_a_failed_claude_call_is_not_exported_as_free(self):
        # Given a failed call whose model has no client-side rate.
        event = {"type": "result", "subtype": "error_during_execution", "is_error": True,
                 "usage": {"output_tokens": 12}, "total_cost_usd": 0,
                 "modelUsage": {"new-id": {"costBasis": "unknown", "costUSD": 0}}}

        # When the client returns the structured failure.
        result = self.invoke(["extraction", "--provider", "anthropic", "--model", "new-id"], [event])

        # Then the failed attempt retains its measured usage and no comparable total price.
        self.assertNotEqual(result.returncode, 0)
        observed = json.loads((self.run_dir / "run.json").read_text())
        self.assertEqual(observed["reported_turn_usage"], [{"output_tokens": 12}])
        self.assertNotIn("reported_total_cost_usd", observed)
        self.assertIsNone(observed["effective_root_model"])

    def test_present_arm_requires_a_researcher_recommendation_before_launch(self):
        # Given a recommendation for the reviewer and a differently named role.
        skill = self.config["skills"]["research-topic"]
        recommendation = skill["recommendations"]["openai"]
        assignment = recommendation.pop("researcher")
        recommendation["language_researcher"] = assignment
        settings = self.temp / "settings.json"
        settings.write_text(json.dumps(self.config))
        args = ["routing", "--model", "test", "--models-config", str(settings), "--recommendation", "present"]

        # When preparing the present arm, then a research assignment is required before client setup.
        result = self.invoke(args, [])
        self.assertNotEqual(0, result.returncode)
        self.assertIn("Specify a researcher and source reviewer", result.stderr)
        self.assertFalse((self.temp / "client-started").exists())

        # When the researcher recommendation has an unknown tier, then preparation still stops.
        recommendation["researcher"] = "missing-tier"
        settings.write_text(json.dumps(self.config))
        self.run_dir = self.temp / "unknown-tier"
        self.args[-1] = str(self.run_dir)
        result = self.invoke(args, [])
        self.assertNotEqual(0, result.returncode)
        self.assertIn("missing-tier", result.stderr)
        self.assertFalse((self.temp / "client-started").exists())

        # When both recommendations resolve, then the active assignments reach the fixture client.
        recommendation["researcher"] = assignment
        del recommendation["language_researcher"]
        settings.write_text(json.dumps(self.config))
        self.run_dir = self.temp / "valid"
        self.args[-1] = str(self.run_dir)
        result = self.invoke(args, [])
        self.assertEqual(0, result.returncode, result.stderr)
        copied = json.loads((self.run_dir / "project/config/models.json").read_text())
        self.assertEqual(skill, copied["skills"]["research-topic"])

    def test_claude_maps_portable_effort_and_omits_an_explicit_default(self):
        self.config["efforts"]["anthropic"]["claude"] = {"low": "fixture-low"}
        settings = self.temp / "settings.json"
        settings.write_text(json.dumps(self.config))
        command = ["extraction", "--provider", "anthropic", "--model", "reader", "--models-config", str(settings)]
        events = [{"type": "result", "subtype": "success", "result": "fixture response"}]
        for requested, expected in (("low", "fixture-low"), ("default", None)):
            with self.subTest(effort=requested):
                self.run_dir = self.temp / requested
                self.args = ["--run-dir", str(self.run_dir), "--effort", requested]
                result = self.invoke(command, events)
                self.assertEqual(0, result.returncode, result.stderr)
                request = json.loads((self.run_dir / "received.json").read_text())["args"]
                if expected is None:
                    self.assertNotIn("--effort", request)
                else:
                    self.assertEqual(expected, request[request.index("--effort") + 1])
                observed = json.loads((self.run_dir / "run.json").read_text())
                self.assertEqual(requested, observed["requested_effort"])
                self.assertEqual(expected, observed["client_effort"])

    def test_unmapped_child_effort_stops_before_starting_the_client(self):
        self.config["efforts"]["openai"]["codex"] = {"high": "high"}
        settings = self.temp / "settings.json"
        settings.write_text(json.dumps(self.config))
        result = self.invoke(["cost", "--model", "test", "--models-config", str(settings), "--child-effort", "low"], [])
        self.assertNotEqual(0, result.returncode)
        self.assertIn("Unsupported effort 'low'", result.stderr)
        self.assertFalse((self.temp / "client-started").exists())

    def test_missing_recommendation_rejects_present_arm_before_launch(self):
        # Given settings without an Anthropic recommendation for these sources.
        self.config["skills"]["research-topic"]["recommendations"].pop("anthropic", None)
        settings = self.temp / "settings.json"
        settings.write_text(json.dumps(self.config))

        # When a caller tries to run a present arm with that fixture.
        result = self.invoke(["routing", "--provider", "anthropic", "--model", "test", "--models-config", str(settings),
                              "--recommendation", "present"], [])

        # Then the harness records the problem without starting the client.
        self.assertNotEqual(result.returncode, 0)
        observed = json.loads((self.run_dir / "run.json").read_text())
        self.assertIn("No research-topic recommendation", observed["error"])
        self.assertFalse((self.run_dir / "received.json").exists())

        # And offline collection records the launch error even though no prompt was written.
        collected = self.invoke_matrix("--collect", str(self.run_dir))
        self.assertEqual(1, collected.returncode, collected.stderr)
        snapshot, = (self.temp / "results").iterdir()
        trial, = json.loads((snapshot / "details.json").read_text())
        self.assertEqual("client_error", trial["summary"]["execution"])
        self.assertEqual("unverified", trial["summary"]["task_status"])
        self.assertEqual(observed["started_at_utc"], trial["summary"]["started_at_utc"])
        self.assertEqual({}, trial["input_sha256"])
        self.assertIsNone(trial["trace_sha256"])

    def test_fixture_digest_is_portable_and_covers_every_participant_input(self):
        # Given two fresh executions of the same case in different locations.
        args = ["routing", "--model", "test", "--recommendation", "present"]
        first = self.invoke(args, [])
        self.assertEqual(first.returncode, 0, first.stderr)
        first_digest = json.loads((self.run_dir / "run.json").read_text())["fixture_sha256"]
        self.run_dir = self.temp / "second"
        self.args[-1] = str(self.run_dir)

        # When the same fixture is prepared again, including its project-local skill links.
        second = self.invoke(args, [])

        # Then the digest matches across locations, including when verified during collection.
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertEqual(fixture_sha256(self.run_dir), first_digest)
        self.assertEqual(json.loads((self.run_dir / "run.json").read_text())["fixture_sha256"], first_digest)

        # And changes to the prompt, sources, role map, other skills or rules all change the digest.
        for name in ("prompt.txt", "project/sources/sv.txt", "project/config/models.json",
                     "project/skills/define-task/references/task-plan.md", "project/rules/review.md"):
            with self.subTest(name=name):
                path = self.run_dir / name
                original = path.read_bytes()
                path.write_bytes(original + b"\n")
                self.assertNotEqual(fixture_sha256(self.run_dir), first_digest)
                path.write_bytes(original)
        (self.run_dir / "project/.agents/skills/research-topic").unlink()
        self.assertNotEqual(fixture_sha256(self.run_dir), first_digest)


if __name__ == "__main__":
    unittest.main()
