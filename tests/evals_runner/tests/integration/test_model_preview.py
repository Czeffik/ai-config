"""Exercise the offline model preview through the public runner command."""

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


from infrastructure.legacy_runtime import verified_file


REPO = Path(__file__).resolve().parents[4]


class ModelPreviewTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.checkout = self.root / "ai config"
        config = self.checkout / "config"
        config.mkdir(parents=True)
        self.settings = config / "models.json"
        (self.checkout / "bin").mkdir()
        shutil.copy2(verified_file("bin/ai-runner"), self.checkout / "bin/ai-runner")
        shutil.copy2(verified_file("config/models.json"), self.settings)
        for name in ("preview.py", "model_selection.py"):
            shutil.copy2(verified_file(f"config/{name}"), config / name)

        self.cwd = self.root / "unrelated directory"
        self.cwd.mkdir()
        home = self.root / "home"
        home.mkdir()
        commands = self.root / "commands"
        commands.mkdir()
        (commands / "python3").symlink_to(sys.executable)
        self.invocations = self.root / "invocations"
        for name in ("git", "docker", "codex", "claude"):
            command = commands / name
            command.write_text('#!/bin/bash\nprintf "%s\\n" "$0" >> "$AI_RUNNER_TEST_INVOCATIONS"\nexit 99\n')
            command.chmod(0o755)
        self.env = {
            "HOME": str(home),
            "PATH": f"{commands}:/usr/bin:/bin",
            "AI_RUNNER_WORKTREES": str(self.root / "worktrees"),
            "AI_DELIVERY_VOLUME": "preview-test-volume",
            "AI_RUNNER_TEST_INVOCATIONS": str(self.invocations),
        }

    def snapshot(self):
        return {path.relative_to(self.root): path.lstat().st_mtime_ns for path in self.root.rglob("*")}

    def run_preview(self, skill="deliver-task", provider="openai", json_output=True):
        before = self.snapshot()
        command = [str(self.checkout / "bin/ai-runner")]
        if json_output:
            command.append("--json")
        result = subprocess.run(
            [*command, "models", skill, "--provider", provider],
            cwd=self.cwd, env=self.env, capture_output=True, text=True, timeout=5,
        )
        self.assertFalse(self.invocations.exists())
        self.assertEqual(before, self.snapshot())
        return result

    def read_preview(self, **kwargs):
        result = self.run_preview(**kwargs)
        self.assertEqual(0, result.returncode, result.stderr)
        return json.loads(result.stdout)

    def test_relocated_launcher_matches_legacy_model_observations(self):
        # Given the pinned legacy observations and a relocated fixture launcher.
        baseline = json.loads((REPO / "tests/runner-contract/models.json").read_text())
        for scenario in baseline["scenarios"]:
            with self.subTest(scenario=scenario["name"]):
                # When running the same command outside the checkout.
                result = subprocess.run([str(self.checkout / "bin/ai-runner"), *scenario["arguments"]],
                                        input=scenario["stdin"], cwd=self.cwd, env=self.env,
                                        capture_output=True, text=True, timeout=5)
                # Then its result matches the recorded compatible output.
                self.assertEqual((scenario["exit_code"], scenario["stdout"], scenario["stderr"]),
                                 (result.returncode, result.stdout, result.stderr))
                self.assertFalse(self.invocations.exists())

    def test_openai_configured_delivery_from_an_unrelated_directory(self):
        # Given the shipped delivery settings in a checkout with spaces.
        # When previewing OpenAI as JSON from outside any Git project.
        output = self.read_preview()
        # Then all delivery roles retain their configured assignments and sources.
        self.assertEqual(("deliver-task", "openai", "codex", "configured"),
                         tuple(output[key] for key in ("skill", "provider", "client", "mode")))
        roles = {role["role"]: role for role in output["roles"]}
        self.assertEqual(["coordinator", "planner", "implementer", "reviewer"], list(roles))
        coordinator = roles["coordinator"]
        self.assertEqual(("gpt-6.3-astra", None, "client default"),
                         tuple(coordinator[key] for key in ("model", "effort", "effort_source")))
        self.assertEqual("defaults.coordinator", coordinator["tier_source"])
        self.assertEqual("providers.openai.frontier", coordinator["model_source"])
        for role in ("planner", "implementer", "reviewer"):
            with self.subTest(role=role):
                self.assertEqual(("gpt-6.2-sol", "high"), (roles[role]["model"], roles[role]["effort"]))
                group = "reviewer" if role == "reviewer" else "worker"
                self.assertEqual(f"defaults.{group}.tier", roles[role]["tier_source"])
                self.assertEqual(f"defaults.{group}.effort", roles[role]["effort_source"])

    def test_anthropic_runtime_models_and_configured_overrides(self):
        # Given a provider with session and inherit assignments.
        # When previewing Anthropic outside a session.
        output = self.read_preview(provider="anthropic")
        # Then runtime models are unresolved and explicit provider mappings are visible.
        self.assertEqual("claude", output["client"])
        roles = {role["role"]: role for role in output["roles"]}
        for role, state in (("coordinator", "session"), ("planner", "inherit")):
            with self.subTest(role=role):
                self.assertEqual((None, state), (roles[role]["model"], roles[role]["model_state"]))
        self.assertEqual("claude-haiku-5-5", roles["implementer"]["model"])
        self.assertEqual("provider_overrides.anthropic.roles.deliver-task.implementer",
                         roles["implementer"]["tier_source"])
        self.assertEqual("claude-sonnet-5-5", roles["reviewer"]["model"])
        self.assertEqual("provider_overrides.anthropic.defaults.reviewer.tier", roles["reviewer"]["tier_source"])
        for role, group in (("planner", "worker"), ("implementer", "worker"), ("reviewer", "reviewer")):
            with self.subTest(role=role):
                self.assertEqual(("default", None), (roles[role]["portable_effort"], roles[role]["effort"]))
                self.assertEqual(f"provider_overrides.anthropic.defaults.{group}.effort",
                                 roles[role]["effort_source"])

    def test_effort_override_preserves_the_configured_model(self):
        # Given an effort-only provider override in the previewed checkout.
        config = json.loads(self.settings.read_text())
        config["provider_overrides"]["openai"] = {
            "roles": {"deliver-task": {"implementer": {"effort": "default"}}},
        }
        self.settings.write_text(json.dumps(config))
        # When previewing that checkout.
        output = self.read_preview()
        # Then only the targeted effort is omitted and its override source is visible.
        roles = {role["role"]: role for role in output["roles"]}
        self.assertEqual("gpt-6.2-sol", roles["implementer"]["model"])
        self.assertIsNone(roles["implementer"]["effort"])
        self.assertEqual("default", roles["implementer"]["portable_effort"])
        self.assertEqual("provider_overrides.openai.roles.deliver-task.implementer.effort",
                         roles["implementer"]["effort_source"])
        self.assertEqual("high", roles["planner"]["effort"])

    def test_unknown_skill_and_provider_fail_offline(self):
        for arguments, problem in (({"skill": "typo-skill"}, "typo-skill"),
                                   ({"provider": "typo-provider"}, "typo-provider")):
            with self.subTest(problem=problem):
                # Given an unknown skill or provider, when previewing those settings.
                result = self.run_preview(**arguments)
                # Then stderr identifies the rejected input.
                self.assertEqual(2, result.returncode)
                self.assertIn(problem, result.stderr)
                self.assertEqual("", result.stdout)

    def test_scoped_recommendation_leaves_the_configured_team_visible(self):
        # Given preferred recommendation mode and no task brief to match its scope.
        config = json.loads(self.settings.read_text())
        config["defaults"]["selection"] = "recommended"
        self.settings.write_text(json.dumps(config))
        # When previewing research settings.
        output = self.read_preview(skill="research-topic")
        # Then the recommendation remains unresolved and the configured researcher is visible.
        self.assertEqual("recommended", output["mode"])
        self.assertEqual("recommendation_unavailable", output["status"])
        researcher = next(role for role in output["roles"] if role["role"] == "researcher")
        self.assertEqual(("gpt-6.2-sol", "high"), (researcher["model"], researcher["effort"]))

    def test_text_identifies_runtime_limits(self):
        # Given the shipped Anthropic configuration, when previewing the text view.
        result = self.run_preview(provider="anthropic", json_output=False)
        # Then it explains both unresolved model states and omitted client effort.
        self.assertEqual(0, result.returncode, result.stderr)
        for detail in ("Configured preview", "session (unresolved)", "inherit (unresolved)",
                       "client default", "claude-haiku-5-5", "observed assignments"):
            self.assertIn(detail, result.stdout)
