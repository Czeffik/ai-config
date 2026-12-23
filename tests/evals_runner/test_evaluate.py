"""Exercise the shared evaluation CLI against an isolated participant executable."""

import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from artifacts import CASES_DIR, REPO, RUNNER
from test_trends import Evaluation
from trends import render


CASES = tuple((CASES_DIR / "decisions").glob("*/*.json"))
ATTEMPTS = sum(2 if path.parent.name == "rules" else 3 for path in CASES)


class Fixture:
    def __init__(self, base):
        self.repo = base / "checkout"
        self.bin = base / "bin"
        self.home = base / "personal"
        self.latest = self.repo / "tests/evals/latest.md"
        self.repo.mkdir()
        (self.bin / "calls").mkdir(parents=True)
        (self.home / ".codex").mkdir(parents=True)
        (self.home / ".agents/skills/personal").mkdir(parents=True)
        for name in (".codex/AGENTS.md", ".codex/hooks.json", ".codex/config.toml", ".agents/skills/personal/SKILL.md"):
            (self.home / name).write_text("PRIVATE_MARKER")
        (self.home / ".codex/auth.json").write_text("{}")
        self.env = {"PATH": str(self.bin), "TMPDIR": str(base), "HOME": str(self.home),
                    "CODEX_HOME": str(self.home / ".codex"), "CODEX_THREAD_ID": "parent",
                    "PRIVATE_MARKER": "personal", "PYTHONDONTWRITEBYTECODE": "1"}
        # Only the test participant and Git are discoverable, even on a logged-in workstation.
        (self.bin / "git").symlink_to(shutil.which("git"))
        executable = self.bin / "codex"
        executable.write_text(f"#!{sys.executable}\n" + (RUNNER / "participant_stub.py").read_text())
        executable.chmod(0o700)
        for name in ("config", "skills", "rules", "tests/evals", "tests/evals_runner"):
            shutil.copytree(REPO / name, self.repo / name,
                            ignore=shutil.ignore_patterns("__pycache__", "results", "latest.md"))
        for name in ("AGENTS.md", ".gitignore"):
            shutil.copyfile(REPO / name, self.repo / name)
        # Background Git maintenance can recreate .git/info after fixture cleanup starts.
        for args in (["init", "-q"], ["config", "maintenance.auto", "false"], ["add", "."],
                     ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                      "commit", "-qm", "Prepare evaluation inputs"]):
            subprocess.run(["git", *args], cwd=self.repo, env=self.env, check=True, timeout=10)

    def invoke(self, *args):
        return subprocess.run([sys.executable, "-B", "tests/evals_runner/evaluate.py", *args],
                              cwd=self.repo, env=self.env, text=True, capture_output=True, timeout=30)

    def calls(self):
        return [json.loads(p.read_text()) for p in (self.bin / "calls").iterdir()]


class EvaluationCLI(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.fixture = Fixture(Path(directory.name).resolve())

    def test_offline_default_and_plan_never_call_the_client(self):
        # Given a readable local report.
        self.fixture.latest.write_text("Existing report\n")
        # When displaying it, previewing the catalog and specifying a suite without opting in.
        display = self.fixture.invoke()
        preview = self.fixture.invoke("--plan")
        guarded = self.fixture.invoke("--suite", "rules")
        # Then all three paths stay offline, including the client version check.
        self.assertEqual(0, display.returncode, display.stderr)
        self.assertEqual("Existing report", display.stdout.strip())
        self.assertEqual(0, preview.returncode, preview.stderr)
        self.assertIn(str(ATTEMPTS), preview.stdout)
        self.assertNotEqual(0, guarded.returncode)
        self.assertFalse((self.fixture.bin / "version-check").exists())
        self.assertEqual([], self.fixture.calls())

    def test_plan_uses_standard_effort_only_for_the_configured_model(self):
        # Given a standard tier with an explicit reasoning effort.
        path = self.fixture.repo / "config/models.json"
        settings = json.loads(path.read_text())
        settings["providers"]["openai"]["standard"] = {"model": "fixture-standard", "effort": "medium"}
        path.write_text(json.dumps(settings))
        # When previewing the default and explicit choices.
        for args, model, effort in (
            ((), "fixture-standard", "medium"),
            (("--effort", "high"), "fixture-standard", "high"),
            (("--model", "other"), "other", "low"),
            (("--model", "other", "--effort", "high"), "other", "high"),
        ):
            with self.subTest(args=args):
                preview = self.fixture.invoke("--plan", *args)
                # Then explicit effort wins and a model override leaves the tier's effort behind.
                self.assertEqual(0, preview.returncode, preview.stderr)
                self.assertIn(f"{model} · {effort} effort", preview.stdout)
        self.assertEqual([], self.fixture.calls())

    def test_mapped_and_default_effort_reach_the_cli_and_preserve_the_observed_grade(self):
        # Given separate portable and client identifiers for the configured benchmark.
        path = self.fixture.repo / "config/models.json"
        config = json.loads(path.read_text())
        config["efforts"]["openai"]["codex"]["medium"] = "fixture-medium"
        del config["efforts"]["openai"]["codex"]["high"]
        path.write_text(json.dumps(config))
        unsupported = self.fixture.invoke("--live", "--suite", "rules", "--effort", "high")
        self.assertIn("Unsupported effort 'high'", unsupported.stderr)
        self.assertFalse((self.fixture.bin / "version-check").exists())
        self.assertEqual([], self.fixture.calls())

        # When running with the baseline and with the client default.
        for args, sent, observed in (
                ((), 'model_reasoning_effort="fixture-medium"', "fixture-medium"),
                (("--effort", "default"), None, "fixture-client-default")):
            with self.subTest(args=args):
                run = self.fixture.invoke("--live", "--suite", "rules", *args)
                self.assertEqual(0, run.returncode, run.stderr)
                raw = Path(next(s.removeprefix("Raw runs: ") for s in run.stdout.splitlines()
                                if s.startswith("Raw runs: ")))
                batch = json.loads((raw / "batch.json").read_text())
                self.assertEqual(None if sent is None else observed, batch["effort"])
                self.assertEqual({observed}, {r["observed"]["effort"] for r in batch["records"]})
                for call in self.fixture.calls():
                    self.assertEqual([] if sent is None else [sent],
                                     [arg for arg in call["args"] if arg.startswith("model_reasoning_effort=")])
                for receipt in (self.fixture.bin / "calls").iterdir():
                    receipt.unlink()
                replay = self.fixture.invoke("--collect", raw)
                self.assertEqual(0, replay.returncode, replay.stderr)
                self.assertIn("| 0 | fail |", replay.stdout)
                if sent is None:
                    self.assertIn(f"client default (observed {observed}) effort", replay.stdout)
                    self.assertEqual(observed, batch["observed_effort"])
                    batch["records"][-1]["observed"]["effort"] = "different"
                    (raw / "batch.json").write_text(json.dumps(batch))
                    altered = self.fixture.invoke("--collect", raw)
                    self.assertEqual(2, altered.returncode, altered.stderr)
                    self.assertIn("| unverified |", altered.stdout)
                    batch["observed_effort"] = "different"
                    (raw / "batch.json").write_text(json.dumps(batch))
                    altered = self.fixture.invoke("--collect", raw)
                    self.assertIn("original benchmark and participant settings", altered.stderr)

    def test_new_skill_without_cases_stops_before_spending_usage(self):
        # Given a new implementation without an evaluation suite.
        skill = self.fixture.repo / "skills/untested"
        skill.mkdir()
        (skill / "SKILL.md").write_text("---\nname: untested\ndescription: Check a fixture.\n---\nRun a check.")
        # When requesting the full run.
        result = self.fixture.invoke("--live")
        # Then the missing suite is identified before any client invocation.
        self.assertNotEqual(0, result.returncode)
        self.assertIn("untested", result.stderr)
        self.assertFalse((self.fixture.bin / "version-check").exists())
        self.assertEqual([], self.fixture.calls())

    def test_explicit_invocation_only_names_the_skill_in_the_treatment(self):
        # Given an explicit-only policy in a temporary checkout.
        policy = self.fixture.repo / "skills/define-task/agents/openai.yaml"
        policy.write_text("policy:\n  allow_implicit_invocation: false\n")
        # When running this suite against the local stub.
        result = self.fixture.invoke("--live", "--suite", "define-task")
        self.assertEqual(0, result.returncode, result.stderr)
        # Then neither control receives the invocation, even during offline regrading.
        calls = self.fixture.calls()
        self.assertTrue(calls)
        for call in calls:
            self.assertEqual(bool(call["skills"]), call["prompt"].startswith("$define-task\n\n"))
        raw = next(s[10:] for s in result.stdout.splitlines() if s.startswith("Raw runs: "))
        self.assertEqual(0, self.fixture.invoke("--collect", raw).returncode)

    def test_complete_comparison_isolates_each_condition_and_regrades_without_the_client(self):
        # Given a participant that finishes with an empty answer and existing output files.
        archive = self.fixture.repo / "tests/evals/decision-matrix-2026-12-13.md"
        with archive.open("a") as report:
            report.write("\nGenerated archive update.\n")
        outputs = self.fixture.repo / "tests/evals/results/private/answer.txt"
        outputs.parent.mkdir(parents=True)
        outputs.write_text("Private participant response\n")
        check = subprocess.run(["git", "check-ignore", str(outputs)], cwd=self.fixture.repo,
                               env=self.fixture.env, text=True, capture_output=True, timeout=10)
        self.assertEqual(0, check.returncode, check.stderr)
        # When explicitly requesting a complete measurement.
        run = self.fixture.invoke("--live")
        self.assertEqual(0, run.returncode, run.stderr + run.stdout)
        calls = self.fixture.calls()
        # Then every attempt has its own project and homes, without personal settings or parent identity.
        self.assertEqual(ATTEMPTS, len(calls))
        for key in ("project", "home", "codex"):
            self.assertEqual(len(calls), len({c[key] for c in calls}))
        for call in calls:
            self.assertEqual([], call["leaks"])
            self.assertEqual([], call["personal_files"])
            self.assertTrue({"read-only", "--ignore-user-config", "agents.enabled=false",
                             'web_search="disabled"'} <= set(call["args"]))
            self.assertFalse(Path(call["codex"]).exists())
        # And only the intended configuration changes between matching prompts.
        for path in CASES:
            with self.subTest(case=path.stem):
                case = json.loads(path.read_text())
                suite = path.parent.name
                matched = [c for c in calls if case["prompt"] in c["prompt"]]
                control = next(c["prompt"] for c in matched if not c["skills"])
                policy = REPO / "skills" / suite / "agents/openai.yaml"
                explicit = policy.is_file() and "allow_implicit_invocation: false" in policy.read_text()
                for call in matched:
                    prefix = f"${suite}\n\n" if explicit and call["skills"] else ""
                    self.assertEqual(prefix + control, call["prompt"])
                self.assertTrue(all(c["sources"] == case["sources"] for c in matched))
                plain = ["sources"]
                rules = sorted(plain + ["AGENTS.md", "rules", "config"])
                expected = [plain, rules]
                if suite != "rules":
                    expected.append(sorted(rules + ["skills", ".agents"]))
                    skill, = [c for c in matched if c["skills"]]
                    self.assertEqual({suite: True}, skill["skills"])
                self.assertCountEqual(expected, [c["contents"] for c in matched])
        report = self.fixture.latest.read_text()
        self.assertEqual(ATTEMPTS, report.count("| 0 | fail |"))
        self.assertEqual(ATTEMPTS, report.count("| 38 |"))
        self.assertEqual(sum(p.parent.name != "rules" for p in CASES),
                         report.count("| Rules + skill | 0 | fail | yes |"))
        # When collecting stored evidence without a participant.
        raw, = [s.removeprefix("Raw runs: ") for s in run.stdout.splitlines() if s.startswith("Raw runs: ")]
        (self.fixture.bin / "codex").unlink()
        replay = self.fixture.invoke("--collect", raw)
        # Then failed answers retain their scores and collection cannot advance the trend.
        self.assertEqual(0, replay.returncode, replay.stderr)
        self.assertEqual(ATTEMPTS, replay.stdout.count("| 0 | fail |"))
        self.assertEqual(report, self.fixture.latest.read_text())
        # When an answer or the supporting evidence changes.
        for name in ("answer.txt", "trace.jsonl", "prompt.txt"):
            with self.subTest(changed=name):
                path = Path(raw) / "001" / name
                original = path.read_text()
                path.write_text(original + "\n")
                # Then collection rejects the changed record.
                self.assertNotEqual(0, self.fixture.invoke("--collect", raw).returncode)
                self.assertEqual(report, self.fixture.latest.read_text())
                path.write_text(original)

    def test_subset_and_failed_runs_preserve_the_last_complete_report(self):
        # Given an earlier complete report.
        original = render(Evaluation.batch())
        self.fixture.latest.write_text(original)
        # When only the rules suite runs.
        subset = self.fixture.invoke("--live", "--suite", "rules")
        # Then paired rule cases stay outside published history.
        self.assertEqual(0, subset.returncode, subset.stderr)
        self.assertEqual(2 * sum(p.parent.name == "rules" for p in CASES), len(self.fixture.calls()))
        self.assertEqual(original, self.fixture.latest.read_text())
        # When a complete request has either a client error or an incomplete trace.
        for marker in ("fail", "incomplete", "missing", "fallback"):
            with self.subTest(marker=marker):
                (self.fixture.bin / marker).touch()
                before = len(self.fixture.calls())
                failed = self.fixture.invoke("--live")
                # Then no incomplete batch can replace the existing measurement.
                self.assertEqual(before + 1, len(self.fixture.calls()))
                self.assertNotEqual(0, failed.returncode)
                self.assertEqual(original, self.fixture.latest.read_text())
                (self.fixture.bin / marker).unlink()

    def test_uncommitted_measured_inputs_block_full_comparisons_before_client_setup(self):
        for name in (
            "config/models.json",
            "rules/architecture.md",
            "skills/define-task/SKILL.md",
            "tests/evals_runner/report.py",
            "tests/evals/cases/decisions/rules/architecture.json",
            "tests/evals/cases/diagnostics/sources/fi.txt",
            "tests/evals/cases/projects/shuttle/project/shuttle.py",
            "tests/evals/cases/projects/shuttle/acceptance.py",
            "tests/evals/cases/projects/java/probes/HiddenChecks.java",
            "tests/evals/standards/java/grade.sh",
        ):
            with self.subTest(path=name):
                # Given an input that differs from the recorded Git revision.
                path = self.fixture.repo / name
                original = path.read_bytes()
                self.addCleanup(path.write_bytes, original)
                path.write_bytes(original + b"\n")

                # When requesting a full comparison.
                result = self.fixture.invoke("--live")
                path.write_bytes(original)

                # Then the runner reports the changed input before querying the client.
                self.assertNotEqual(0, result.returncode)
                self.assertIn(name, result.stderr)
                self.assertFalse((self.fixture.bin / "version-check").exists())
                self.assertEqual([], self.fixture.calls())

    def test_untracked_runner_file_blocks_a_full_comparison(self):
        # Given a new measured source file absent from the recorded revision.
        name = "tests/evals_runner/new_check.py"
        (self.fixture.repo / name).write_text("# A new check.\n")

        # When requesting a full comparison.
        result = self.fixture.invoke("--live")

        # Then the runner reports the untracked path before querying the client.
        self.assertNotEqual(0, result.returncode)
        self.assertIn(name, result.stderr)
        self.assertFalse((self.fixture.bin / "version-check").exists())
        self.assertEqual([], self.fixture.calls())
