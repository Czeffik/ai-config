"""Exercise deterministic workflow preparation using disposable repositories."""

from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

from infrastructure.workflow_prepare import MEASURED_PATHS, REPO, _commit, git, prepare_workflow, preview_workflow, source_revision


class CommittedSource:
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        temporary = tempfile.TemporaryDirectory(prefix="workflow-source-")
        cls.addClassCleanup(temporary.cleanup)
        cls.source = Path(temporary.name).resolve()
        for name in (*MEASURED_PATHS, ".gitignore", "bin/ai-runner", "documentation/delivery.md",
                     "documentation/ai-runner.md"):
            original, path = REPO / name, cls.source / name
            if original.is_dir():
                shutil.copytree(original, path, ignore=shutil.ignore_patterns("__pycache__"), symlinks=True)
            elif original.is_file():
                path.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(original, path)
        _commit(cls.source, "Committed workflow evaluation source")
        binding = patch("infrastructure.workflow_prepare.REPO", cls.source)
        binding.start()
        cls.addClassCleanup(binding.stop)



class WorkflowPreparationTest(CommittedSource, unittest.TestCase):
    def test_preview_keeps_treatments_in_declared_order_and_changes_intended_roles(self):
        # Given the Shuttle case, preview the full team and one selected variant.
        teams = preview_workflow()["teams"]
        selected = preview_workflow("worker")["teams"]

        # Then the position is stable and each treatment changes its intended roles only.
        self.assertEqual(["control", "coordinator", "worker"], [row["variant"] for row in teams])
        self.assertEqual([teams[2]], selected)
        control, coordinator, workers = (row["team"] for row in teams)
        self.assertEqual(control[1:], coordinator[1:])
        self.assertNotEqual(control[0][1:], coordinator[0][1:])
        self.assertEqual([control[0], control[3]], [workers[0], workers[3]])
        self.assertTrue(all(left[1:] != right[1:] for left, right in zip(control[1:3], workers[1:3])))

    def test_prepared_runs_share_clean_base_and_use_separate_runtime_configuration(self):
        with tempfile.TemporaryDirectory() as temporary:
            control, worker = (Path(temporary) / variant for variant in ("control", "worker"))
            first = prepare_workflow(control, "control", "shuttle-one")
            second = prepare_workflow(worker, "worker", "shuttle-two")

            self.assertEqual(first["base"], second["base"])
            self.assertNotEqual(first["configuration"], second["configuration"])
            self.assertNotEqual(first["runtime_revision"], second["runtime_revision"])
            files = git(control / "project", "ls-tree", "-r", "--name-only", "HEAD").splitlines()
            self.assertIn("shuttle.py", files)
            self.assertFalse({"TASK.md", "brief.md", "acceptance.py", "config/models.json"} & set(files))
            self.assertTrue((control / "runtime/config/models.json").is_file())
            self.assertTrue((control / "brief.md").is_file())
            discovery = control / "codex-home/skills/deliver-task/SKILL.md"
            self.assertEqual(control.resolve() / "runtime/skills/deliver-task/SKILL.md", discovery.resolve())
            with self.assertRaises(FileExistsError):
                prepare_workflow(control, "control", "shuttle-one")

    def test_legacy_launcher_revision_requires_original_source_for_recovery(self):
        # Given a committed source with the old launcher layout.
        with tempfile.TemporaryDirectory() as temporary:
            source = Path(temporary)
            (source / "ai-runner").write_text("legacy launcher\n")
            previous = _commit(source, "Legacy launcher")
            (source / "bin").mkdir()
            (source / "ai-runner").rename(source / "bin/ai-runner")
            (source / "ai-runner").mkdir()
            (source / "ai-runner/package.json").write_text("{}\n")
            git(source, "add", "--all")
            git(source, "commit", "--quiet", "--no-gpg-sign", "-m", "Move launcher")
            with patch("infrastructure.workflow_prepare.REPO", source):
                # New application files are outside the historical runtime inventory.
                (source / "ai-runner/package.json").write_text("changed\n")
                self.assertEqual(git(source, "rev-parse", "HEAD"), source_revision())
                # When validating the old revision after the move, then recovery is explicit.
                with self.assertRaisesRegex(ValueError, "Use the original committed evaluation source revision"):
                    source_revision(previous)

    def test_prepare_rejects_dirty_source_before_creating_a_run(self):
        config = self.source / "config/models.json"
        original = config.read_bytes()
        config.write_bytes(original + b"\n")
        self.addCleanup(config.write_bytes, original)
        with tempfile.TemporaryDirectory() as temporary:
            run = Path(temporary) / "run"
            with self.assertRaisesRegex(ValueError, "committed measurement inputs"):
                prepare_workflow(run, "control", "shuttle-test")
            self.assertFalse(run.exists())
