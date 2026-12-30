"""Verify the runtime inventory in each participant workspace."""

import os
from pathlib import Path
import shutil
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from infrastructure.artifacts import REPO, fixture_sha256
import infrastructure.delivery_project as delivery_project
import infrastructure.fixtures as fixtures
from infrastructure import participant


SHARED = {"config/agent-tiers.md", "config/models.json", "rules/collaboration.md"}
DELIVERY = {
    "skills/deliver-task/SKILL.md",
    "skills/deliver-task/agents/openai.yaml",
    "skills/deliver-task/references/use.md",
    "skills/deliver-task/references/empty.md",
    "skills/deliver-task/run.sh",
    "skills/deliver-task/state.py",
}
IMPLEMENTATION = {
    "skills/implement-change/SKILL.md",
    "skills/implement-change/agents/openai.yaml",
    "skills/implement-change/references/worker.md",
}
RESEARCH = {"skills/research-topic/SKILL.md"}
MAINTAINER_FILES = (
    "rules/AGENTS.md", "rules/README.md",
    "config/AGENTS.md", "config/README.md", "config/models.schema.json",
    "skills/AGENTS.md", "skills/deliver-task/AGENTS.md", "skills/implement-change/AGENTS.md",
    "skills/research-topic/AGENTS.md", "skills/deliver-task/agents/AGENTS.md",
    "skills/retired/SKILL.md", "skills/retired/agents/openai.yaml",
    "skills/deliver-task/references/AGENTS.md", "skills/implement-change/references/AGENTS.md",
    "skills/deliver-task/references/nested/use.md", "skills/deliver-task/__pycache__/state.pyc",
    "skills/deliver-task/notes.md", "skills/implement-change/run.sh",
)


class RuntimeInputs(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.checkout = self.root / "source checkout"
        for name in SHARED | DELIVERY | IMPLEMENTATION | RESEARCH:
            self.write_source(name, "runtime content\n")
        shutil.copyfile(REPO / "config/models.json", self.checkout / "config/models.json")
        self.write_source("skills/deliver-task/SKILL.md", "[rule](../../rules/collaboration.md)\n")
        self.write_source("skills/implement-change/references/worker.md", "[rule](../../../rules/collaboration.md)\n")
        self.write_source("skills/deliver-task/references/empty.md", "")
        (self.checkout / "skills/deliver-task/run.sh").chmod(0o755)
        for module in (delivery_project, fixtures, participant):
            source = patch.object(module, "REPO", self.checkout)
            source.start()
            self.addCleanup(source.stop)

    def write_source(self, name, text):
        path = self.checkout / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def prepare(self, fixture, name):
        run = self.root / name
        run.mkdir()
        if fixture == "decision":
            case = SimpleNamespace(suite="deliver-task", prompt="Decide from the evidence.",
                                   conditions=("plain", "rules", "skill"), sources={"source.txt": "evidence"})
            digest = participant.prepare(run, case, "skill")
        elif fixture == "delivery":
            team = {"coordinator": "root", "implementer": "worker", "reviewer": "standard"}
            digest = delivery_project.prepare(run, "C", team, "high")["tree"]
        else:
            args = SimpleNamespace(case="cost", client=fixture)
            config_text = (self.checkout / "config/models.json").read_text()
            _, evidence = fixtures.save_participant_inputs(args, run, config_text, child_effort="default")
            digest = evidence["fixture_sha256"]
        return run / "project", digest

    def test_participant_projects_keep_runtime_paths_and_ignore_maintainer_guidance(self):
        all_skills = ("deliver-task", "implement-change", "research-topic")
        profiles = (
            ("decision", ".agents", ("deliver-task",), DELIVERY, "SKILL.md"),
            ("delivery", ".agents", ("implement-change",), IMPLEMENTATION, "references/worker.md"),
            ("codex", ".agents", all_skills, DELIVERY | IMPLEMENTATION | RESEARCH, "SKILL.md"),
            ("claude", ".claude", all_skills, DELIVERY | IMPLEMENTATION | RESEARCH, "SKILL.md"),
        )
        # Given equivalent participant fixtures before adding future maintainer files.
        originals = {fixture: self.prepare(fixture, fixture + " baseline")[1]
                     for fixture, *_ in profiles}
        for name in MAINTAINER_FILES:
            self.write_source(name, "maintainer guidance\n")
        self.write_source("skills/retired/SKILL.md", " \n")
        self.write_source("skills/ai-runner/SKILL.md", "Operator access only.")
        references = self.checkout / "skills/deliver-task/references"
        (references / "linked.md").symlink_to("AGENTS.md")

        for fixture, catalog, skills, skill_files, reference in profiles:
            with self.subTest(fixture=fixture):
                # When the same inputs are prepared from a checkout with that guidance.
                project, digest = self.prepare(fixture, fixture + " with guidance")

                # Then only runtime files are visible and the measured input is identical.
                actual = {path.relative_to(project).as_posix()
                          for folder in ("config", "rules", "skills")
                          for path in (project / folder).rglob("*") if path.is_file() or path.is_symlink()}
                self.assertEqual(SHARED | skill_files, actual)
                self.assertEqual(originals[fixture], digest)
                for skill in skills:
                    discovered = project / catalog / "skills" / skill
                    self.assertEqual(Path("../../skills") / skill, discovered.readlink())
                    self.assertEqual(project / "skills" / skill, discovered.resolve())
                if fixture in ("decision", "delivery"):
                    self.assertEqual(Path("rules/collaboration.md"), (project / "AGENTS.md").readlink())
                    self.assertEqual("runtime content\n", (project / "AGENTS.md").read_text())
                document = (project / catalog / "skills" / skills[0] / reference).resolve()
                link = "../../../rules/collaboration.md" if fixture == "delivery" else "../../rules/collaboration.md"
                self.assertIn(f"]({link})", document.read_text())
                self.assertEqual(project / "rules/collaboration.md", (document.parent / link).resolve())
                if "deliver-task" in skills:
                    self.assertTrue(os.access(project / "skills/deliver-task/run.sh", os.X_OK))
                if fixture != "delivery":
                    moved = project.parent.rename(self.root / (fixture + " moved"))
                    self.assertEqual(digest, fixture_sha256(moved))

        # When a runtime rule changes, then each fixture's digest changes.
        self.write_source("rules/collaboration.md", "updated runtime content\n")
        for fixture, original in originals.items():
            with self.subTest(fixture=fixture):
                _, updated = self.prepare(fixture, fixture + " runtime update")
                self.assertNotEqual(original, updated)
