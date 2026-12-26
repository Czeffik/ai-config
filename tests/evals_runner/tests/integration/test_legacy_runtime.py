"""Qualify the frozen inputs used by the evaluator's historical workflows."""

import json
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

from infrastructure import legacy_runtime
from infrastructure.model_settings import selection
from infrastructure.workflow_prepare import _runtime, _load_config, git


class LegacyRuntimeTest(unittest.TestCase):
    def test_inventory_covers_exact_files_and_metadata(self):
        # Given the checked-in compatibility input inventory.
        fixture = legacy_runtime.FIXTURE
        expected = json.loads((fixture / "inventory.json").read_text())

        # When verifying the frozen inputs.
        actual = legacy_runtime.verify_inventory()

        # Then all files are accounted for, with the original revision for each input.
        self.assertEqual(expected, actual)
        self.assertEqual(1, actual["version"])
        self.assertEqual({"c85db90321b7f2ac17865d447c4e50f558ccaaa6"},
                         {item["revision"] for item in actual["files"]})
        self.assertEqual(fixture / "config/model_selection.py", Path(selection.__file__).resolve())

    def test_verify_rejects_missing_changed_extra_and_non_executable_inputs(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            for change in ("missing", "changed", "extra", "mode", "link"):
                with self.subTest(change=change):
                    # Given an isolated fixture with altered inputs.
                    fixture = root / change
                    shutil.copytree(legacy_runtime.FIXTURE, fixture)
                    launcher = fixture / "bin/ai-runner"
                    if change == "missing":
                        launcher.unlink()
                    if change == "changed":
                        launcher.write_text("changed\n")
                    if change == "extra":
                        (fixture / "extra.txt").touch()
                    if change == "mode":
                        launcher.chmod(0o644)
                    if change == "link":
                        launcher.unlink()
                        launcher.symlink_to(legacy_runtime.FIXTURE / "bin/ai-runner")

                    # When verifying the inventory, then every change fails closed.
                    with self.assertRaisesRegex(ValueError, "Legacy evaluation"):
                        legacy_runtime.verify_inventory(fixture)

    def test_prepare_runtime_with_no_production_runner_or_resolver(self):
        # Given a checkout with shared instructions and skills and no production legacy code.
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source checkout"
            source.mkdir()
            (source / "rules").mkdir()
            (source / "rules/collaboration.md").write_text("Fixture shared rules\n")
            (source / "skills/deliver-task").mkdir(parents=True)
            (source / "skills/deliver-task/SKILL.md").write_text("Current delivery instructions\n")
            (source / "skills/define-task").mkdir()
            (source / "skills/define-task/SKILL.md").write_text("Active planning instructions\n")
            destination = root / "prepared runtime"

            # When building a compatible runtime from the legacy inventory.
            with patch("infrastructure.workflow_prepare.REPO", source):
                revision = _runtime(destination, _load_config())

            # Then the manifest pins the copied legacy inputs and preserves shared skills.
            files = set(git(destination, "ls-tree", "-r", "--name-only", revision).splitlines())
            self.assertIn("bin/ai-runner", files)
            self.assertIn("config/preview.py", files)
            self.assertIn("config/models.json", files)
            self.assertIn("rules/collaboration.md", files)
            self.assertIn("skills/define-task/SKILL.md", files)
            self.assertNotIn("skills/deliver-task/loop.py", files)
            self.assertEqual((legacy_runtime.FIXTURE / "skills/deliver-task/SKILL.md").read_bytes(),
                             (destination / "skills/deliver-task/SKILL.md").read_bytes())
            self.assertEqual(0o755, (destination / "bin/ai-runner").stat().st_mode & 0o777)
            self.assertEqual(0o755, (destination / "skills/deliver-task/run.sh").stat().st_mode & 0o777)
