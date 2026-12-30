"""Exercise the shared evaluation CLI against an isolated participant executable."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from infrastructure.artifacts import CASES_DIR, REPO, RUNNER
from functional.test_pipeline_e2e import DOCKER_STUB
from integration.test_trends import Evaluation
from interfaces.trends import render


CASES = tuple((CASES_DIR / "decisions").glob("*/*.json"))
ATTEMPTS = sum(2 if path.parent.name == "rules" else 3 for path in CASES)


class Fixture:
    def __init__(self, base):
        self.base = base
        self.repo = base / "checkout"
        self.bin = base / "bin"
        self.home = base / "personal"
        self.latest = self.repo / "tests/evals/latest.md"
        self.published = self.latest.with_suffix(".json")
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
        executable.write_text(f"#!{sys.executable}\n" + (RUNNER / "tests/participant_stub.py").read_text())
        executable.chmod(0o700)
        for name in ("config", "skills", "rules", "tests/evals", "tests/evals_runner"):
            shutil.copytree(REPO / name, self.repo / name,
                            ignore=shutil.ignore_patterns("__pycache__", "results", "latest.md", "latest.json", "skills.md"))
        for name in ("AGENTS.md", ".gitignore", "bin/ai-runner", "documentation/delivery.md",
                     "documentation/ai-runner.md"):
            path = self.repo / name
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(REPO / name, path)
        self.git("init", "-q")
        # Background Git maintenance can recreate .git/info after fixture cleanup starts.
        self.git("config", "maintenance.auto", "false")
        self.commit()

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, env=self.env, text=True, timeout=10).strip()

    def commit(self):
        self.git("add", ".")
        self.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                 "commit", "-qm", "Prepare evaluation inputs")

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

        self.fixture.commit()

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
                    self.assertNotEqual(0, altered.returncode)
                    self.assertIn("Saved measurement changed", altered.stderr)

    def test_operational_skills_preserve_the_measured_decision_inventory(self):
        # Given the installed procedure alongside the frozen measured cases.
        for name in ("resolve-conflict", "ai-runner"):
            self.assertTrue((self.fixture.repo / "skills" / name / "SKILL.md").is_file())
        # When previewing all decision suites.
        result = self.fixture.invoke("--plan")
        # Then it keeps the original measured inventory and starts no participant.
        self.assertEqual(0, result.returncode, result.stderr)
        header, *cases = result.stdout.splitlines()
        self.assertTrue(header.startswith("84 attempts ·"), header)
        self.assertEqual(30, len(cases))
        self.assertFalse(any(case.startswith(("resolve-conflict/", "ai-runner/")) for case in cases))
        self.assertFalse((self.fixture.bin / "version-check").exists())
        self.assertEqual([], self.fixture.calls())

    def test_new_skill_without_cases_stops_before_spending_usage(self):
        # Given a new implementation without an evaluation suite.
        skill = self.fixture.repo / "skills/untested"
        skill.mkdir()
        (skill / "SKILL.md").write_text("---\nname: untested\ndescription: Check a fixture.\n---\nRun a check.")
        # When requesting the full run.
        result = self.fixture.invoke("--live")
        # Then the missing suite is identified before any client invocation.
        self.assertNotEqual(0, result.returncode)
        self.assertIn("Unmatched skill or suite: ['untested']", result.stderr)
        self.assertFalse((self.fixture.bin / "version-check").exists())
        self.assertEqual([], self.fixture.calls())

    def test_unknown_decision_suite_still_blocks_catalog_discovery(self):
        # Given a valid decision case under a suite with no matching skill.
        cases = self.fixture.repo / "tests/evals/cases/decisions"
        unknown = cases / "unknown-suite"
        unknown.mkdir()
        shutil.copyfile(cases / "rules/architecture.json", unknown / "example.json")
        # When previewing the catalog.
        result = self.fixture.invoke("--plan")
        # Then the unmatched suite is rejected before consulting a client.
        self.assertNotEqual(0, result.returncode)
        self.assertIn("Unmatched skill or suite: ['unknown-suite']", result.stderr)
        self.assertFalse((self.fixture.bin / "version-check").exists())
        self.assertEqual([], self.fixture.calls())

    def test_explicit_invocation_only_names_the_skill_in_the_treatment(self):
        # Given an explicit-only policy in a temporary checkout.
        policy = self.fixture.repo / "skills/define-task/agents/openai.yaml"
        policy.write_text("policy:\n  allow_implicit_invocation: false\n")
        self.fixture.commit()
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
        archive = self.fixture.repo / "tests/evals/README.md"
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
        self.assertEqual(ATTEMPTS, run.stdout.count("| 0 | fail |"))
        self.assertEqual(ATTEMPTS, run.stdout.count("| 38 |"))
        report = self.fixture.published.read_bytes()
        # When collecting stored evidence without a participant.
        raw, = [s.removeprefix("Raw runs: ") for s in run.stdout.splitlines() if s.startswith("Raw runs: ")]
        (self.fixture.bin / "codex").unlink()
        replay = self.fixture.invoke("--collect", raw)
        # Then failed answers retain their scores and collection cannot advance the trend.
        self.assertEqual(0, replay.returncode, replay.stderr)
        self.assertEqual(ATTEMPTS, replay.stdout.count("| 0 | fail |"))
        self.assertEqual(report, self.fixture.published.read_bytes())
        # When an answer or the supporting evidence changes.
        for name in ("answer.txt", "trace.jsonl", "prompt.txt"):
            with self.subTest(changed=name):
                path = Path(raw) / "001" / name
                original = path.read_text()
                path.write_text(original + "\n")
                # Then collection rejects the changed record.
                self.assertNotEqual(0, self.fixture.invoke("--collect", raw).returncode)
                self.assertNotEqual(0, self.fixture.invoke("--collect", raw, "--publish").returncode)
                self.assertEqual(report, self.fixture.published.read_bytes())
                path.write_text(original)

    def test_subset_and_failed_runs_preserve_the_last_complete_report(self):
        # Given an earlier complete report.
        original = render(Evaluation.batch())
        self.fixture.latest.write_text(original)
        # When only the rules suite runs.
        subset = self.fixture.invoke("--live", "--suite", "rules")
        # Then only the selected attempts appear in the new report.
        self.assertEqual(0, subset.returncode, subset.stderr)
        self.assertEqual(2 * sum(p.parent.name == "rules" for p in CASES), len(self.fixture.calls()))
        self.assertEqual(original, self.fixture.latest.read_text())
        results = json.loads(self.fixture.invoke("results", "--show").stdout)
        self.assertTrue(results)
        self.assertTrue(all(scope.startswith("decision/rules/") for scope in results))
        # When a complete request has either a client error or an incomplete trace.
        for marker in ("fail", "incomplete", "missing", "fallback"):
            with self.subTest(marker=marker):
                (self.fixture.bin / marker).touch()
                before = len(self.fixture.calls())
                failed = self.fixture.invoke("--live")
                # Then partial evidence leaves the earlier verified measurements in place.
                self.assertEqual(before + 1, len(self.fixture.calls()))
                self.assertNotEqual(0, failed.returncode)
                self.assertEqual(original, self.fixture.latest.read_text())
                display = self.fixture.invoke("results", "--show")
                self.assertEqual(0, display.returncode, display.stderr)
                updated = json.loads(display.stdout)
                self.assertEqual({key: value["rows"] for key, value in results.items()},
                                 {key: value["rows"] for key, value in updated.items() if value["rows"]})
                self.assertTrue(any(value["partials"] for value in updated.values()))
                (self.fixture.bin / marker).unlink()

    def test_uncommitted_measured_inputs_block_full_comparisons_before_client_setup(self):
        for name in (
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

    def test_interruption_publishes_completed_and_started_attempts(self):
        executable = self.fixture.bin / "codex"
        program = executable.read_text().replace(
            '    if (directory / "fail").exists():',
            '    if len(list((directory / "calls").iterdir())) == 2:\n'
            '        os.kill(os.getppid(), 2)\n'
            '        return 130\n'
            '    if (directory / "fail").exists():',
        )
        executable.write_text(program)
        result = self.fixture.invoke("--live", "--suite", "define-task")
        self.assertEqual(130, result.returncode, result.stderr)
        self.assertEqual(2, len(self.fixture.calls()))
        raw, = [line.removeprefix("Raw runs: ") for line in result.stdout.splitlines()
                if line.startswith("Raw runs: ")]
        shown = self.fixture.invoke("results", "--show")
        self.assertEqual(0, shown.returncode, shown.stderr)
        results = json.loads(shown.stdout)
        self.assertEqual(1, sum(len(scope["rows"]) for scope in results.values()))
        partial, = [item for scope in results.values() for item in scope["partials"]]
        self.assertEqual("interrupted", partial["status"])
        self.assertIsNone(partial["usd"])
        self.assertNotIn("attempts", partial["details"])
        self.assertNotIn("retries", partial["details"])

        published = self.fixture.published.read_bytes()
        (self.fixture.bin / "codex").unlink()
        replay = self.fixture.invoke("--collect", raw, "--publish")
        self.assertEqual(0, replay.returncode, replay.stderr)
        self.assertEqual(published, self.fixture.published.read_bytes())

    def test_custom_model_publication_is_unranked_and_configured_matrix_matches(self):
        suite = ("--suite", "deliver-task", "--effort", "low")
        default = self.fixture.invoke("--live", *suite)
        self.assertEqual(0, default.returncode, default.stderr)
        for model in ("custom-one", "custom-two"):
            published = self.fixture.invoke("--live", *suite, "--model", model)
            self.assertEqual(0, published.returncode, published.stderr)
        self.assertEqual(18, len(self.fixture.calls()))
        before = json.loads(self.fixture.invoke("results", "--show").stdout)

        # A filtered matrix cell must replace the configured direct observation.
        measured = self.fixture.invoke("matrix", "--live", *suite, "--tier", "standard",
                                       "--case", "review-recovery", "--publish")
        self.assertEqual(0, measured.returncode, measured.stderr)
        after = json.loads(self.fixture.invoke("results", "--show").stdout)
        scope = "decision/deliver-task/review-recovery"
        self.assertEqual(9, len(after[scope]["rows"]))
        for row, previous_team, previous_run in after[scope]["rows"]:
            self.assertIsNone(previous_team)
            if row["variant"] == "standard:low":
                prior_ids = {item[0]["uid"] for item in before[scope]["rows"]}
                self.assertIn(previous_run[0], prior_ids)
            else:
                self.assertEqual("custom:low", row["variant"])
                self.assertIn([row, previous_team, previous_run], before[scope]["rows"])
        self.assertEqual(21, len(self.fixture.calls()))

        repeated = self.fixture.invoke("--live", *suite, "--model", "custom-one")
        self.assertEqual(0, repeated.returncode, repeated.stderr)
        later = json.loads(self.fixture.invoke("results", "--show", scope).stdout)[scope]
        prior_ids = {row["uid"] for row, *_ in after[scope]["rows"]
                     if row["team"][0][1] == "custom-one"}
        self.assertEqual(3, len(prior_ids))
        self.assertEqual(prior_ids, {previous_run[0] for row, previous_team, previous_run in later["rows"]
                                    if row["team"][0][1] == "custom-one" and previous_team is None})
        raw, = [line.removeprefix("Raw runs: ") for line in repeated.stdout.splitlines()
                if line.startswith("Raw runs: ")]
        saved = self.fixture.published.read_bytes()
        replayed = self.fixture.invoke("--collect", raw, "--publish")
        self.assertEqual(0, replayed.returncode, replayed.stderr)
        self.assertEqual(saved, self.fixture.published.read_bytes())
        self.assertEqual(27, len(self.fixture.calls()))

    def test_client_default_effort_has_repeat_deltas_without_grid_ranking(self):
        scope = "decision/deliver-task/review-recovery"
        args = ("--live", "--suite", "deliver-task", "--effort")
        for effort in ("medium", "default"):
            measured = self.fixture.invoke(*args, effort)
            self.assertEqual(0, measured.returncode, measured.stderr)
        first = json.loads(self.fixture.invoke("results", "--show", scope).stdout)[scope]["rows"]
        variants = ["standard:medium"] * 3 + ["standard:default"] * 3
        self.assertCountEqual(variants, [row["variant"] for row, *_ in first])
        prior_ids = set()
        for row, previous_team, previous_run in first:
            self.assertIsNone(previous_team)
            self.assertIsNone(previous_run)
            if row["variant"] == "standard:default":
                self.assertEqual("fixture-client-default", row["details"]["observed_effort"])
                prior_ids.add(row["uid"])
        self.assertEqual(3, len(prior_ids))

        repeated = self.fixture.invoke(*args, "default")
        self.assertEqual(0, repeated.returncode, repeated.stderr)
        latest = json.loads(self.fixture.invoke("results", "--show", scope).stdout)[scope]["rows"]
        self.assertCountEqual(variants, [row["variant"] for row, *_ in latest])
        compared = set()
        for row, previous_team, previous_run in latest:
            self.assertIsNone(previous_team)
            if row["variant"] == "standard:default":
                self.assertEqual("fixture-client-default", row["details"]["observed_effort"])
                compared.add(previous_run[0])
        self.assertEqual(prior_ids, compared)

        raw, = [line.removeprefix("Raw runs: ") for line in repeated.stdout.splitlines()
                if line.startswith("Raw runs: ")]
        saved = self.fixture.published.read_bytes()
        (self.fixture.bin / "codex").unlink()
        replayed = self.fixture.invoke("--collect", raw, "--publish")
        self.assertEqual(0, replayed.returncode, replayed.stderr)
        self.assertEqual(saved, self.fixture.published.read_bytes())
        self.assertEqual(18, len(self.fixture.calls()))

    def test_corrupt_canonical_report_blocks_paid_dispatch_without_side_effects(self):
        self.fixture.published.write_text("invalid report")
        auth = self.fixture.home / ".codex/auth.json"
        auth.unlink()
        for args in (("--live", "--suite", "deliver-task"),
                     ("matrix", "--live", "--suite", "deliver-task", "--tier", "standard",
                      "--effort", "low", "--publish")):
            with self.subTest(args=args):
                rejected = self.fixture.invoke(*args)
                self.assertNotEqual(0, rejected.returncode)
                self.assertIn("Invalid published latest.json", rejected.stderr)
        self.assertEqual("invalid report", self.fixture.published.read_text())
        self.assertFalse((self.fixture.published.parent / "results").exists())
        self.assertFalse((self.fixture.bin / "version-check").exists())
        self.assertEqual([], self.fixture.calls())

    def test_selected_live_run_preflights_publishable_settings_and_revision(self):
        auth = self.fixture.home / ".codex/auth.json"
        auth.unlink()
        rejected = self.fixture.invoke("--live", "--suite", "define-task", "--model", "private/path")
        self.assertIn("cannot be represented", rejected.stderr)
        path = self.fixture.repo / "rules/architecture.md"
        path.write_text(path.read_text() + "\n")
        dirty = self.fixture.invoke("--live", "--suite", "define-task")
        self.assertIn("rules/architecture.md", dirty.stderr)
        self.assertFalse((self.fixture.bin / "version-check").exists())
        self.assertEqual([], self.fixture.calls())
        self.assertFalse(self.fixture.published.exists())

    def test_selected_publication_replays_and_regenerates_with_scoped_advice(self):
        live = self.fixture.invoke("--live", "--suite", "define-task")
        self.assertEqual(0, live.returncode, live.stderr)
        raw, = [line.removeprefix("Raw runs: ") for line in live.stdout.splitlines() if line.startswith("Raw runs: ")]
        original = self.fixture.published.read_bytes()
        (self.fixture.bin / "codex").unlink()
        replay = self.fixture.invoke("--collect", raw, "--publish")
        self.assertEqual(0, replay.returncode, replay.stderr)
        self.assertEqual(original, self.fixture.published.read_bytes())

        all_results = self.fixture.invoke("results", "--show")
        self.assertEqual(0, all_results.returncode, all_results.stderr)
        scope, evidence = next(iter(json.loads(all_results.stdout).items()))
        selected = self.fixture.invoke("results", "--show", scope)
        self.assertEqual({scope: evidence}, json.loads(selected.stdout))
        advice = self.fixture.base / "advice.json"
        advice.write_text(json.dumps({scope: {"digest": evidence["digest"],
                                             "text": "Failed answers leave the best setting unverified."}}))
        result = self.fixture.invoke("results", "--advice", advice)
        self.assertEqual(0, result.returncode, result.stderr)
        page = self.fixture.latest.parent / "skills.md"
        contents = page.read_bytes()
        self.assertIn(b"best setting unverified", contents)
        snapshot = self.fixture.published.read_bytes()
        page.unlink()
        result = self.fixture.invoke("results", "--render")
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(contents, page.read_bytes())
        self.assertEqual(snapshot, self.fixture.published.read_bytes())
        advice.write_text(json.dumps({scope: {"digest": "0" * 64, "text": "Stale advice."}}))
        self.assertNotEqual(0, self.fixture.invoke("results", "--advice", advice).returncode)
        self.assertEqual(snapshot, self.fixture.published.read_bytes())

        measured_input = self.fixture.repo / "rules/architecture.md"
        measured_input.write_text(measured_input.read_text() + "\n")
        self.fixture.commit()
        rejected = self.fixture.invoke("--collect", raw, "--publish")
        self.assertIn("Measured inputs changed", rejected.stderr)
        self.assertNotEqual(0, rejected.returncode)
        self.assertEqual(snapshot, self.fixture.published.read_bytes())

    def test_workflow_preparation_and_import_use_offline_git_and_runner_status(self):
        plan = self.fixture.invoke("workflow", "plan", "--variant", "control")
        self.assertEqual(0, plan.returncode, plan.stderr)
        self.assertEqual(["control"], [team["variant"] for team in json.loads(plan.stdout)["teams"]])
        run = self.fixture.base / "workflow"
        prepared = self.fixture.invoke("workflow", "prepare", "--variant", "control", "--run-id", "shuttle-cli", run)
        self.assertEqual(0, prepared.returncode, prepared.stderr)
        manifest_path = run / "manifest.json"
        manifest = json.loads(manifest_path.read_text())
        docker = self.fixture.bin / "docker"
        docker.write_text(f"#!{sys.executable}\n" + DOCKER_STUB)
        docker.chmod(0o700)
        env = self.fixture.env | {
            "PATH": self.fixture.env["PATH"] + os.pathsep + os.path.dirname(sys.executable) + os.pathsep + os.defpath,
            "AI_RUNNER_WORKTREES": str(self.fixture.base / "worktrees"),
            "AI_DELIVERY_VOLUME": "test-runner", "AI_DELIVERY_E2E_STATE": str(self.fixture.base / "runner.sqlite3"),
        }
        def command(*args):
            result = subprocess.run([run / "runtime/bin/ai-runner", "--json", *args], cwd=run / "project",
                                    env=env, text=True, capture_output=True, timeout=30)
            self.assertEqual(0, result.returncode, result.stderr)
            return result.stdout

        command("start", manifest["run"], (run / "brief.md").read_text().strip())
        status = run / "status.json"
        status.write_text(command("status", manifest["run"]))
        evidence = run / "evidence.json"
        binding = {key: manifest[key] for key in ("run", "task", "base", "configuration", "rubric")}
        binding.update(head=manifest["base"], client="codex-cli-0.177.4")
        evidence.write_text(json.dumps({"binding": binding, "state": "interrupted", "segments": [
            {"id": "segment-one", "attempt": "first", "state": "interrupted"},
        ]}))
        args = ("workflow", "import", manifest_path, status, evidence)
        checked = self.fixture.invoke(*args)
        self.assertEqual(0, checked.returncode, checked.stderr)
        self.assertFalse(self.fixture.published.exists())
        published = self.fixture.invoke(*args, "--publish")
        self.assertEqual(0, published.returncode, published.stderr)
        self.assertIn("interrupted", published.stdout)
        snapshot = self.fixture.published.read_bytes()
        self.fixture.commit()
        self.assertNotEqual(manifest["revision"], self.fixture.git("rev-parse", "HEAD"))
        replayed = self.fixture.invoke(*args, "--publish")
        self.assertEqual(0, replayed.returncode, replayed.stderr)
        self.assertEqual(snapshot, self.fixture.published.read_bytes())

        runtime_guide = self.fixture.repo / "documentation/delivery.md"
        original_guide = runtime_guide.read_text()
        runtime_guide.write_text(original_guide + "\n")
        self.fixture.commit()
        rejected = self.fixture.invoke(*args, "--publish")
        self.assertIn("Measured workflow inputs changed", rejected.stderr)
        self.assertNotEqual(0, rejected.returncode)
        self.assertEqual(snapshot, self.fixture.published.read_bytes())
        runtime_guide.write_text(original_guide)
        self.fixture.commit()
        binding["run"] = "wrong-run"
        evidence.write_text(json.dumps({"binding": binding}))
        self.assertNotEqual(0, self.fixture.invoke(*args, "--publish").returncode)
        self.assertEqual(snapshot, self.fixture.published.read_bytes())
        self.assertEqual([], self.fixture.calls())
        self.assertFalse((self.fixture.bin / "version-check").exists())
