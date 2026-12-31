"""Exercise decision catalog loading and measured input selection with real files and Git."""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from domain.trials import trials
from fixtures.decision_cli import Fixture
from infrastructure import decision_inputs
from infrastructure.artifacts import CASES_DIR, REPO


class DecisionCatalog(unittest.TestCase):
    def test_operational_skills_preserve_the_measured_decision_inventory(self):
        # Given the installed procedures and measured case files in this checkout.
        for name in ("resolve-conflict", "ai-runner", "wallet-experiment"):
            self.assertTrue((REPO / "skills" / name / "SKILL.md").is_file())

        # When loading the decision catalog and expanding its trials.
        cases = decision_inputs.catalog()
        identities = [f"{case.suite}/{case.name}" for case in cases]

        # Then its measured inventory is complete and ordered, with only benchmarked skills.
        expected = sorted(path.relative_to(CASES_DIR / "decisions").with_suffix("").as_posix()
                          for path in (CASES_DIR / "decisions").glob("*/*.json"))
        self.assertEqual(expected, identities)
        self.assertEqual(30, len(cases))
        self.assertEqual(84, len(list(trials(cases))))
        self.assertTrue({"resolve-conflict", "ai-runner", "wallet-experiment"}.isdisjoint(case.suite for case in cases))

    def test_unknown_suite_cannot_enter_the_catalog(self):
        # Given a valid rules case copied under a suite with no matching skill.
        with TemporaryDirectory() as name:
            base = Path(name)
            cases = base / "cases/decisions"
            source = CASES_DIR / "decisions/rules/architecture.json"
            for suite in ("rules", "unknown-suite"):
                case = cases / suite / source.name
                case.parent.mkdir(parents=True)
                case.write_bytes(source.read_bytes())

            # When loading the isolated catalog, then it identifies the unmatched suite.
            with patch.object(decision_inputs, "REPO", base), patch.object(decision_inputs, "CASES_DIR", base / "cases"):
                with self.assertRaisesRegex(ValueError, r"Unmatched skill or suite: \['unknown-suite'\]"):
                    decision_inputs.catalog()


class MeasuredGitInputs(unittest.TestCase):
    def test_tracked_and_untracked_measured_inputs_block_verification(self):
        # Given changes across each measured group, plus an untracked runner input.
        with TemporaryDirectory() as name:
            fixture = Fixture(Path(name).resolve())
            paths = (
                "config/models.json",
                "rules/architecture.md",
                "skills/define-task/SKILL.md",
                "tests/evals_runner/src/interfaces/research_report.py",
                "tests/evals/cases/decisions/rules/architecture.json",
                "tests/evals/cases/diagnostics/sources/fi.txt",
                "tests/evals/cases/projects/shuttle/project/shuttle.py",
                "tests/evals/cases/projects/shuttle/acceptance.py",
                "tests/evals/cases/projects/java/probes/HiddenChecks.java",
                "tests/evals/standards/java/grade.sh",
            )
            for name in paths:
                with (fixture.repo / name).open("ab") as stream:
                    stream.write(b"\n")
            untracked = "tests/evals_runner/untracked.py"
            (fixture.repo / untracked).write_text("# A new measured file.\n")

            # When verifying the checkpoint revision, then all changed paths are reported.
            with patch.object(decision_inputs, "REPO", fixture.repo):
                with self.assertRaisesRegex(ValueError, "Commit the measured inputs") as error:
                    decision_inputs.measured_revision()
            for path in (*paths, untracked):
                with self.subTest(path=path):
                    self.assertIn(path, str(error.exception))
