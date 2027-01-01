"""Resolve a private copy without interpreting assets as host commands."""

import json
from pathlib import Path
import tempfile
import unittest

from fixtures.definition import example
from infrastructure.definition_inputs import load_definition


class DefinitionInputs(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.path = self.home / "experiment.json"
        self.definition = example()

    def test_external_definition_resolves_sources_and_grader_bytes_relative_to_its_owner(self):
        # Given two tasks in an external definition with one grader.
        definition = self.definition
        definition["tasks"].append(dict(definition["tasks"][0], name="second"))
        definition["executors"][0]["tasks"].append("second")
        definition["graders"][0]["tasks"].append("second")
        self.path.write_text(json.dumps(definition))
        script = self.home / "check.py"
        script.write_text("raise RuntimeError('preview must not run this file')")
        # When inspecting a changed grader or report.
        first, other = load_definition(self.path)
        (self.home / "readme.md").write_text("Results")
        self.assertEqual([first, other], load_definition(self.path))
        script.write_text("raise RuntimeError('different grader')")
        changed, _ = load_definition(self.path)
        # Then all plans bind the authored settings, task and grader, independently of reports.
        self.assertEqual(str(self.home / "repo"), first["input"]["source"])
        self.assertEqual("second", other["task"])
        self.assertNotEqual(first["plugins"], changed["plugins"])
        self.assertEqual(definition, first["definition"])

    def test_controlled_starter_cannot_claim_a_different_base(self):
        # Given an unrelated revision on the pinned starter.
        task = self.definition["tasks"][0]
        task.update(prompt="TASK.md", environment={"image": "sha256:" + "1" * 64, "network": False,
                                                  "setup": [], "checks": ["public", "submitted"]})
        task["inputs"][0].update(source="wallet-starter", revision="unknown")
        self.definition["graders"] = [{"name": "checks", "tasks": ["edit"], "builtin": "wallet",
                                       "range": [0, 9], "required": True, "minimumScore": 9}]
        self.path.write_text(json.dumps(self.definition))
        # When resolving, then never silently substitute the actual Wallet starter.
        with self.assertRaisesRegex(ValueError, "starter"):
            load_definition(self.path)

    def test_selected_git_revision_changes_the_plan_but_dirty_files_and_reports_do_not(self):
        # Given a real local project and a private grading file.
        from infrastructure.delivery_project import git
        from infrastructure.experiment_plan import preview
        project = self.home / "repo"
        project.mkdir()
        git(project, "init", "-q", "--template=", "-b", "main")
        (project / "start").write_text("first")
        git(project, "add", "start")
        git(project, "commit", "-qm", "Start the fixture")
        (self.home / "check.py").write_text("raise RuntimeError('not part of preview')")
        self.path.write_text(json.dumps(self.definition))
        # When inspecting a changed working file, then the selected commit still defines the task.
        first = preview(load_definition(self.path)[0])
        (project / "start").write_text("next")
        (self.home / "readme.md").write_text("Unrelated results")
        self.assertEqual(first, preview(load_definition(self.path)[0]))
        self.assertEqual(["start"], list(first["shared"]["files"]))
        self.assertNotIn("Wallet", first["variants"]["one"]["prompt"])
        self.assertNotIn("check.py", first["variants"]["one"]["prompt"])
        self.assertIsNone(first["task_runtime"])
        # When the named branch advances, then the effective plan changes.
        git(project, "commit", "-qam", "Advance the fixture")
        second = preview(load_definition(self.path)[0])
        for key in ("plan_sha256", "shared_sha256"):
            self.assertNotEqual(first[key], second[key])

    def test_selected_grader_cannot_be_read_from_a_predecessor(self):
        # Given a private script removed before the selected base.
        from infrastructure.delivery_project import git
        from infrastructure.experiment_plan import preview

        project = self.home / "repo"
        project.mkdir()
        git(project, "init", "-q", "--template=", "-b", "main")
        script = self.home / "check.py"
        script.write_text("raise RuntimeError('private grading code')")
        (project / "earlier.py").write_bytes(script.read_bytes())
        (project / "start").write_text("Public")
        git(project, "add", "--all")
        git(project, "commit", "-qm", "Create the original files")
        git(project, "rm", "-q", "earlier.py")
        git(project, "commit", "-qm", "Remove the private file")
        self.path.write_text(json.dumps(self.definition))
        # When resolving the selected project, then the private grader must remain outside reachable history.
        with self.assertRaisesRegex(ValueError, "private grader"):
            preview(load_definition(self.path)[0])
