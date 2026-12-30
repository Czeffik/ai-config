"""Check the shipped research settings and the grading import boundary."""

import subprocess
import sys
import unittest

from domain.research_roles import child_assignments
from infrastructure.artifacts import RUNNER
from infrastructure.model_settings import load_config


class ResearchSettingsTest(unittest.TestCase):
    def test_import_grader_without_loading_fixture_files(self):
        source = """
import sys
from unittest.mock import patch
with patch("pathlib.Path.read_text", side_effect=AssertionError("Unexpected file read")):
    import domain.workflow_checks
assert "infrastructure.fixtures" not in sys.modules
"""
        result = subprocess.run([sys.executable, "-c", source], cwd=RUNNER / "src", capture_output=True, text=True, timeout=5)
        self.assertEqual(0, result.returncode, result.stderr)

    def test_configured_research_uses_shared_defaults_with_provider_exceptions(self):
        # Given the shipped settings and a coordinator chosen by the caller.
        config = load_config()
        for provider, researcher, reviewer in (
            ("openai", ("gpt-6.2-sol", "high"), ("gpt-6.2-sol", "high")),
            ("anthropic", ("claude-haiku-5-5", None), ("claude-sonnet-5-5", None)),
        ):
            with self.subTest(provider=provider):
                # When resolving both roles without an explicit child effort.
                meta = {"case": "research", "provider": provider}
                team = [(member.model, member.effort) for member in child_assignments(meta, config, "chosen").values()]
                # Then only OpenAI requests Sol and high effort.
                self.assertEqual([researcher, reviewer], team)
