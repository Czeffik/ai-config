"""Use the public evaluator with an external Git input and the authoring example."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from infrastructure.artifacts import RUNNER, SUITE
from infrastructure.delivery_project import git
from tests.integration.test_python_grader import EXAMPLE_PLUGIN, IMAGE


class PrivateExperiment(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.path = self.home / "experiment.json"
        self.run_dir = self.home / "private"
        self.repo = self.home / "repo"
        self.repo.mkdir()
        git(self.repo, "init", "--quiet", "--template=", "-b", "main")
        (self.repo / "README.md").write_text("Disposable project")
        git(self.repo, "add", "--all")
        git(self.repo, "commit", "-qm", "Start the project")
        self.definition = json.loads((SUITE / "experiments/template.json").read_text())
        self.definition["name"] = "disposable"
        self.definition["tasks"][0].update(prompt="Deliver a file named answer.txt.")
        self.definition["tasks"][0]["inputs"][0].update(source="repo", revision="main")
        self.definition["executors"][0]["settings"]["effort"] = "medium"
        self.script = self.home / "graders/check.py"
        self.script.parent.mkdir()
        self.script.write_text(EXAMPLE_PLUGIN)
        self.plugin = {"name": "check", "python": "graders/check.py", "image": IMAGE or "sha256:" + "1" * 64,
                       "tasks": ["edit"], "required": True, "evidence": "source", "range": [0, 1], "weight": 1}

    def cli(self, *args, status=0):
        self.path.write_text(json.dumps(self.definition))
        command = [sys.executable, "-B", RUNNER / "evaluate.py", *args]
        result = subprocess.run(command, cwd=self.home, text=True, capture_output=True, timeout=100)
        self.assertEqual(status, result.returncode, result.stderr)
        return result.stderr if status == 1 else json.loads(result.stdout) if result.stdout else None

    def test_preview_and_drift_checks_never_start_the_local_grader(self):
        # Given a private external definition.
        self.definition["graders"] = [self.plugin]
        self.script.write_text("raise RuntimeError('preview must not run this file')")
        plan = self.cli("preview", self.path)
        self.assertEqual(str(self.home), plan["report_owner"])
        self.assertEqual(1, plan["planned_attempts"])
        self.assertEqual("medium", plan["variants"]["one"]["requested"]["effort"])
        # When a grader changes, then the old plan is unusable, even offline.
        self.script.write_text(EXAMPLE_PLUGIN)
        error = self.cli("run", self.path, self.run_dir, "--offline", "--expect", plan["plan_sha256"], status=1)
        self.assertIn("drifted", error)
        self.assertFalse(self.run_dir.exists())

    def test_distinct_tasks_share_the_variant_but_no_evidence_or_pairings(self):
        # Given two tasks applying the same selected review without a JDK, Docker or answer bank.
        d = self.definition
        d["tasks"].append(dict(d["tasks"][0], name="another"))
        d["executors"][0]["tasks"].append("another")
        d["graders"][0]["tasks"].append("another")
        plan = self.cli("preview", self.path)
        # When running both, then there are two independent reports, one per task.
        result = self.cli("run", self.path, self.run_dir, "--offline", "--expect", plan["plan_sha256"])
        self.assertEqual(result, self.cli("collect", self.run_dir))
        self.assertEqual(2, len({block["run"] for block in result["blocks"]}))
        self.assertEqual(["edit", "another"], [block["attempts"][0]["task"] for block in result["blocks"]])
        for block in result["blocks"]:
            self.assertEqual([], block["paired"])
            self.assertEqual("unverified", block["attempts"][0]["grade"]["status"])

    @unittest.skipUnless(IMAGE, "requires a qualified local Python image")
    def test_isolated_plugin_replay_and_regrading_use_the_same_frozen_original(self):
        # Given the guide's isolated Python grader.
        self.definition["graders"] = [self.plugin]
        plan = self.cli("preview", self.path)
        # When executing the inspected definition, then the report reflects the anonymous delivery.
        result = self.cli("run", self.path, self.run_dir, "--offline", "--expect", plan["plan_sha256"])
        attempt, = result["attempts"]
        self.assertEqual("completed", attempt["workflow"]["stop"])
        self.assertEqual("pass", attempt["grade"]["status"], attempt["grade"])
        self.assertEqual(1, attempt["grade"]["score"])
        self.assertEqual(1, attempt["capture"]["commits"])
        self.assertFalse((self.repo / "answer.txt").exists())
        self.assertTrue((self.run_dir / "report.md").exists())
        # When regrading, then the participant and original remain unchanged.
        again = self.cli("collect", self.run_dir, "--regrade")
        self.assertEqual(attempt["grade"], again["attempts"][0]["grade"])
        self.assertEqual(result["run"], again["run"])
        # And ordinary replay still works without the plugin. Regrading drift cannot erase a complete result.
        self.script.write_text("raise RuntimeError('changed')")
        self.assertEqual(again, self.cli("collect", self.run_dir))
        self.assertIn("changed", self.cli("collect", self.run_dir, "--regrade", status=1))
        self.assertEqual(again, self.cli("collect", self.run_dir))

    def test_independent_assessments_remain_distinct_on_one_original(self):
        # Given a completed offline delivery and an outstanding independent review.
        plan = self.cli("preview", self.path)
        result = self.cli("run", self.path, self.run_dir, "--offline", "--expect", plan["plan_sha256"])
        attempt, = result["attempts"]
        directory = self.run_dir / attempt["id"]
        path = directory / "review-review.json"
        form = json.loads(path.read_text())
        # When two judgments are collected, then the original and both verified forms remain available.
        for status in ("pass", "fail"):
            form.update(reviewer="Reviewer", independent=True,
                        result=dict(status=status, reason="Inspected the result.", score=None, evidence="answer.txt"))
            path.write_text(json.dumps(form))
            collected = self.cli("collect", self.run_dir)
            self.assertEqual(result["run"], collected["run"])
            self.assertEqual(status, collected["attempts"][0]["release"]["status"])
        self.assertEqual({"pass", "fail"}, {json.loads(p.read_text())["result"]["status"]
                                           for p in directory.glob("assessment-*.json")})
        error = self.cli("draft", self.path, self.run_dir, self.home / "draft", status=1)
        self.assertIn("complete live blocks", error)

    def test_reviewed_installation_is_scoped_to_the_verified_definition(self):
        # Given two owners, a shared index and a synthetic live receipt without a client.
        from infrastructure.comparison_project import prepare
        from infrastructure.experiment_store import begin, checkpoint, freeze, start, writer

        owner = self.home / "disposable"
        owner.mkdir()
        self.path = owner / "experiment.json"
        self.definition["tasks"][0]["inputs"][0]["source"] = str(self.repo)
        self.definition["execution"]["retry"] = {"limit": 1, "on": ["timeout"]}
        plan = self.cli("preview", self.path)
        other = self.home / "another"
        other.mkdir()
        (other / "experiment.json").write_text(json.dumps(dict(self.definition, name="another")))
        (other / "readme.md").write_text("# Experiment · another\n")
        index = self.home / "readme.md"
        index.write_text("Index")
        protected = [index, self.path, *other.iterdir()]
        expected = [file.read_bytes() for file in protected]
        self.run_dir.mkdir(mode=0o700)
        with writer(self.run_dir):
            batch = start(self.run_dir, plan, "live")
            directory, row = begin(self.run_dir, batch, plan["matrix"][0])
        draft = self.home / "draft"
        args = ["draft", self.path, self.run_dir, draft]
        old = "# Experiment · disposable\n\nEarlier measurement"
        page = owner / "readme.md"
        page.write_text(old)
        # When evidence is still incomplete, then no replacement can be drafted.
        self.cli("collect", self.run_dir, status=2)
        self.assertIn("complete live blocks", self.cli(*args, status=1))
        self.assertFalse(draft.exists())
        # A confirmed timeout counts as a stop. Its authorized retry needs its own review.
        stopped = dict(binding=prepare(directory, source=plan["config"]["input"]), handoff=None,
                       approval_seconds=0.0, sessions=[], usage_complete=False, gaps=[],
                       workflow=dict(stop="timeout", stage="implementation", internal_ready=False, corrections=None))
        freeze(directory, row, stopped, 1, plan["config"])
        retry = dict(plan["matrix"][0], id=row["id"] + "-retry1", retry_of=row["id"])
        directory, row = begin(self.run_dir, batch, retry)
        binding = prepare(directory, source=plan["config"]["input"])
        (binding.project / "answer.txt").write_text("ready")
        git(binding.project, "add", "answer.txt")
        git(binding.project, "commit", "-qm", "Deliver the answer")
        outcome = dict(binding=binding, handoff="See answer.txt", approval_seconds=0.0, sessions=[],
                       usage_complete=False, gaps=[], workflow=dict(stop="completed", stage="implementation",
                                                                  internal_ready=False, corrections=None))
        freeze(directory, row, outcome, 1, plan["config"])
        checkpoint(self.run_dir, batch)
        self.cli("collect", self.run_dir, "--regrade")
        self.assertIn("complete live blocks", self.cli(*args, status=1))
        review = directory / "review-review.json"
        form = json.loads(review.read_text())
        form.update(reviewer="Reviewer", independent=True,
                    result=dict(status="pass", reason="Inspected the result.", score=None, evidence="answer.txt"))
        review.write_text(json.dumps(form))
        self.cli("collect", self.run_dir)
        # When publishing the reviewed summary, then only its owning page is installed.
        self.cli(*args)
        self.assertEqual(old, page.read_text())
        self.cli(*args, "--install-reviewed")
        self.assertEqual((draft / "readme.md").read_bytes(), (owner / "readme.md").read_bytes())
        self.assertIn("timeout", page.read_text())
        self.assertIn("pass", page.read_text())
        self.assertEqual(expected, [file.read_bytes() for file in protected])
        self.assertEqual(["experiment.json", "readme.md"], sorted(p.name for p in owner.iterdir()))
