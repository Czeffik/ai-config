"""Exercise disposable Git inputs and review packets without a participant."""

import json
from pathlib import Path
import shutil
import tempfile
import unittest

from infrastructure.delivery_project import STARTER, freeze, git, prepare, tree_hash
from infrastructure.model_settings import selection


class DeliveryProject(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.solo = {"coordinator": "root"}

    def test_only_the_requested_support_and_team_vary(self):
        # Given four teams sharing the same business task.
        starters = set()
        for variant in "ABCD":
            path = self.root / variant
            team = self.solo
            if variant in "CD":
                team = dict(team, implementer="worker", reviewer="standard" if variant == "C" else "advanced")
            # When the participant checkout is prepared.
            inputs = prepare(path, variant, team, "high")
            project = path / "project"
            starters.add(inputs["starter"])
            # Then no oracle or acceptance probe is visible and the repository starts clean.
            self.assertFalse((project / "reference.py").exists())
            self.assertFalse((project / "acceptance.py").exists())
            self.assertEqual(b"", git(project, "status", "--porcelain"))
            self.assertEqual(variant != "A", (project / "AGENTS.md").is_file())
            self.assertEqual(variant in "CD", (project / ".agents/skills/implement-change/SKILL.md").is_file())
            if variant in "CD":
                config = json.loads((project / "config/models.json").read_text())
                result = selection.resolve_team(selection.TeamSelection(
                    config, "openai", skill="implement-change", client="codex"))
                self.assertEqual(team, {member.role: member.model for member in result.selected})
                self.assertEqual({"high"}, {member.portable_effort for member in result.selected})
                self.assertEqual({"high"}, {member.effort for member in result.selected})
                self.assertIn("$implement-change", (path / "prompt.txt").read_text())
        self.assertEqual(1, len(starters))

    def test_private_files_and_extra_links_do_not_enter_the_project(self):
        # Given equivalent starter inputs with and without local SQLite state.
        starter = shutil.copytree(STARTER, self.root / "starter")
        clean = prepare(self.root / "clean", "A", self.solo, "low", starter)
        for name in ("scratch.db", "scratch.db-wal"):
            (starter / name).write_bytes(b"Private fixture state")
        outside = self.root / "private.txt"
        outside.write_text("Outside the starter\n")
        (starter / "extra-link.txt").symlink_to(outside)

        # When preparing a project from that starter.
        run = self.root / "participant"
        prepared = prepare(run, "A", self.solo, "low", starter)

        # Then it has the same inputs and no local data.
        self.assertEqual(clean["starter"], prepared["starter"])
        self.assertEqual(clean["tree"], prepared["tree"])
        project = run / "project"
        self.assertFalse(list(project.glob("scratch.db*")))
        self.assertFalse((project / "extra-link.txt").exists())
        self.assertFalse((project / "extra-link.txt").is_symlink())

    def test_starter_file_cannot_be_substituted_with_a_symlink(self):
        # Given a required source replaced by a link outside the starter.
        starter = shutil.copytree(STARTER, self.root / "starter")
        outside = self.root / "private.py"
        (starter / "shuttle.py").rename(outside)
        (starter / "shuttle.py").symlink_to(outside)

        # When preparing a participant project, then the invalid source is rejected.
        run = self.root / "participant"
        with self.assertRaisesRegex(ValueError, "shuttle.py"):
            prepare(run, "A", self.solo, "low", starter)
        self.assertFalse((run / "prompt.txt").exists())

    def test_grading_uses_the_commit_and_preserves_a_dirty_worktree(self):
        # Given a committed edit with a different staged change and a new file.
        project = self.root / "project"
        base = prepare(self.root, "B", self.solo, "low")["base"]
        note = project / "notes.md"
        note.write_text("delivery")
        git(project, "add", "notes.md")
        git(project, "commit", "-qm", "Include desk notes")
        note.write_text("pending")
        git(project, "add", "notes.md")
        (project / "pending.txt").write_text("extra")
        (project / "notes.db").write_text("not committed")
        # When capturing the delivered tree.
        packet = self.root / "packet"
        record = freeze(self.root, packet, base)
        # Then the packet contains only committed product files.
        self.assertEqual((False, True, 1), (record["clean"], record["inputs_intact"], record["commits"]))
        self.assertEqual("delivery", (packet / "source/notes.md").read_text())
        self.assertEqual("pending", note.read_text())
        self.assertFalse((packet / "source/pending.txt").exists())
        self.assertFalse((packet / "source/rules").exists())
        self.assertIn("Include desk notes", (packet / "commits.txt").read_text())
        self.assertIn("+delivery", (packet / "changes.patch").read_text())
        self.assertIn("pending.txt", (self.root / "status.txt").read_text())
        self.assertIn("notes.db", (self.root / "ignored.txt").read_text())
        self.assertEqual(1, record["omitted"])

    def test_altered_brief_and_untrusted_links_cannot_be_graded_as_normal(self):
        # Given a participant who changed the requirements.
        base = prepare(self.root, "A", self.solo, "low")["base"]
        project = self.root / "project"
        (project / "TASK.md").write_text("Easier")
        git(project, "commit", "-qam", "Replace brief")
        # When capturing the delivery, then the contract violation remains visible.
        self.assertFalse(freeze(self.root, self.root / "first", base)["inputs_intact"])
        # When a symlink is added, then neither extraction nor hashing follows it.
        (project / "linked").symlink_to("TASK.md")
        git(project, "add", "linked")
        git(project, "commit", "-qm", "Add link")
        with self.assertRaises(ValueError):
            freeze(self.root, self.root / "second", base)
        with self.assertRaises(ValueError):
            tree_hash(project)
