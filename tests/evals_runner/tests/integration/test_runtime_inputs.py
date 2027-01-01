"""Verify the guidance inventory and fingerprints used by experiment profiles."""

import json
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

from infrastructure.artifacts import REPO
from infrastructure.delivery_project import tree_hash
from infrastructure import experiment_plan
from infrastructure.runtime_inputs import copy_skill_inputs


REQUESTED = {"model": "gpt-6-luna", "effort": "low"}
SHARED = {"config/agent-tiers.md", "config/models.json", "rules/collaboration.md"}
SKILL_FILES = {
    "skills/deliver-task/SKILL.md", "skills/deliver-task/agents/openai.yaml",
    "skills/deliver-task/references/use.md", "skills/deliver-task/references/empty.md",
    "skills/define-task/SKILL.md", "skills/implement-change/SKILL.md",
}
DOCS = {f"documentation/{name}.md" for name in ("delivery", "runner-recovery", "ai-runner")}
MAINTAINERS = ("ai-runner", "define-experiment", "wallet-experiment")
PROFILES = {"plain": set(), "rules": SHARED, "skills": SHARED | SKILL_FILES | DOCS, "task": set()}


class RuntimeInputs(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.checkout = self.root / "source checkout"
        for name in SHARED | SKILL_FILES | DOCS:
            self.write_source(name, "runtime content\n")
        shutil.copyfile(REPO / "config/models.json", self.checkout / "config/models.json")
        self.write_source("skills/deliver-task/SKILL.md", "[rule](../../rules/collaboration.md)\n")
        self.write_source("skills/deliver-task/references/empty.md", "")
        self.enterContext(patch.object(experiment_plan, "REPO", self.checkout))

    def write_source(self, name, text):
        path = self.checkout / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def prepare(self, profile, label, requested=REQUESTED):
        guidance = self.root / f"{profile}-{label}"
        experiment_plan.prepare_guidance(guidance, profile, requested)
        return guidance, tree_hash(guidance)

    def test_exact_profile_inventory_and_fingerprint_ignore_maintainer_files(self):
        # Given ordinary guidance and a second source inventory with excluded files.
        baselines = {profile: self.prepare(profile, "original")[1] for profile in PROFILES}
        for name in (
            "rules/AGENTS.md", "rules/README.md", "config/AGENTS.md", "config/README.md",
            "config/models.schema.json", "skills/AGENTS.md", "skills/deliver-task/AGENTS.md",
            "skills/deliver-task/run.sh", "skills/deliver-task/agents/extra.yaml",
            "skills/deliver-task/references/AGENTS.md", "skills/deliver-task/references/.hidden.md",
            "skills/deliver-task/references/nested/use.md", "skills/retired/agents/openai.yaml",
            *(f"skills/{name}/SKILL.md" for name in MAINTAINERS),
        ):
            self.write_source(name, "maintainer or inactive material\n")
        self.write_source("rules/retired.md", " \n")
        self.write_source("skills/retired/SKILL.md", " \n")
        (self.checkout / "skills/deliver-task/references/linked.md").symlink_to("use.md")

        for profile, expected in PROFILES.items():
            with self.subTest(profile=profile):
                # When preparing each experiment profile, then only its frozen inputs are present.
                guidance, fingerprint = self.prepare(profile, "with-exclusions")
                actual = {path.relative_to(guidance).as_posix() for path in guidance.rglob("*") if path.is_file()}
                self.assertEqual(expected, actual)
                self.assertEqual(baselines[profile], fingerprint)
                moved = guidance.rename(self.root / f"{profile}-moved")
                self.assertEqual(fingerprint, tree_hash(moved))
                if profile == "skills":
                    manifest = moved / "skills/deliver-task/SKILL.md"
                    link = "../../rules/collaboration.md"
                    self.assertIn(f"]({link})", manifest.read_text())
                    self.assertEqual(moved / "rules/collaboration.md", (manifest.parent / link).resolve())

    def test_inactive_linked_and_maintainer_skills_are_unavailable_for_discovery(self):
        # Given an inactive manifest, a linked skill, a linked manifest, and active maintainer skills.
        self.write_source("skills/retired/SKILL.md", " \n")
        self.write_source("skills/redirected/README.md", "Linked manifest below\n")
        (self.checkout / "skills/redirected/SKILL.md").symlink_to("../deliver-task/SKILL.md")
        (self.checkout / "skills/linked").symlink_to("deliver-task", target_is_directory=True)
        for name in MAINTAINERS:
            self.write_source(f"skills/{name}/SKILL.md", "Maintainer skill\n")

        # When asking to prepare each skill directly, then the catalog exposes none of them.
        target = self.root / "guidance"
        for name in (*MAINTAINERS, "linked", "redirected", "retired"):
            with self.subTest(name=name):
                self.assertFalse(copy_skill_inputs(self.checkout, target, name))
        self.assertFalse(target.exists())

    def test_effective_rules_skills_and_model_settings_change_the_appropriate_fingerprint(self):
        # Given baseline profiles and a changed rule, then only guidance users see new fingerprints.
        baseline = {profile: self.prepare(profile, "baseline")[1] for profile in PROFILES}
        self.write_source("rules/collaboration.md", "A changed participant rule\n")
        after_rule = {profile: self.prepare(profile, "changed-rule")[1] for profile in PROFILES}
        for profile in PROFILES:
            self.assertEqual(profile in {"rules", "skills"}, after_rule[profile] != baseline[profile])

        # When skill instructions change, then only skills guidance changes.
        self.write_source("skills/implement-change/SKILL.md", "A changed implementation skill\n")
        self.assertEqual(after_rule["rules"], self.prepare("rules", "changed-skill")[1])
        self.assertNotEqual(after_rule["skills"], self.prepare("skills", "changed-skill")[1])

        # When applying another model and effort, then that assignment is frozen in configuration.
        requested = {"model": "gpt-6.1-terra", "effort": "high"}
        guidance, fingerprint = self.prepare("rules", "changed-settings", requested)
        config = json.loads((guidance / "config/models.json").read_text())
        self.assertEqual({"experiment": "gpt-6.1-terra"}, config["providers"]["openai"])
        self.assertEqual({"tier": "experiment", "effort": "high"}, config["defaults"]["worker"])
        self.assertNotIn("openai", config["provider_overrides"])
        self.assertNotEqual(after_rule["rules"], fingerprint)
