"""Exercise the shared evaluation CLI against an isolated participant executable."""

import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest

from fixtures.decision_cli import Fixture, RULE_CASE, SMALL_CATALOG
from infrastructure.artifacts import CASES_DIR


CASES = tuple((CASES_DIR / "decisions").glob("*/*.json"))
ATTEMPTS = sum(2 if path.parent.name == "rules" else 3 for path in CASES)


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

    def test_offline_default_ignores_retired_markdown_history(self):
        self.fixture.latest.with_name("latest.md").write_text("Obsolete history")
        display = self.fixture.invoke()
        self.assertEqual(0, display.returncode, display.stderr)
        self.assertIn("No published results yet", display.stdout)
        self.assertEqual([], self.fixture.calls())

    def test_plan_reports_the_requested_model_and_effort(self):
        # Given a standard tier with an explicit reasoning effort.
        path = self.fixture.repo / "config/models.json"
        settings = json.loads(path.read_text())
        settings["providers"]["openai"]["standard"] = {"model": "fixture-standard", "effort": "medium"}
        path.write_text(json.dumps(settings))
        # When previewing a different model and explicitly selecting an effort.
        preview = self.fixture.invoke("--plan", "--model", "other", "--effort", "high")

        # Then the CLI forwards both choices.
        self.assertEqual(0, preview.returncode, preview.stderr)
        self.assertIn("other · high effort", preview.stdout)
        self.assertEqual([], self.fixture.calls())

    def test_mapped_and_default_effort_reach_the_cli_and_preserve_the_observed_grade(self):
        # Given one paired case and separate portable and client effort identifiers.
        self.fixture.use_decision_cases(RULE_CASE)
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

    def test_standalone_collection_rejects_unsupported_and_corrupt_checkpoints(self):
        # Given a standalone measurement that can be collected offline.
        self.fixture.use_decision_cases(RULE_CASE)
        run = self.fixture.invoke("--live", "--suite", "rules")
        self.assertEqual(0, run.returncode, run.stderr)
        root = Path(next(line.removeprefix("Raw runs: ") for line in run.stdout.splitlines()
                         if line.startswith("Raw runs: ")))
        batch = root / "batch.json"
        snapshot = self.fixture.published.read_bytes()
        (self.fixture.bin / "codex").unlink()
        replay = self.fixture.invoke("--collect", root)
        self.assertEqual(0, replay.returncode, replay.stderr)

        data = json.loads(batch.read_text())
        for changed, options, error in (
                ({**data, "version": 1}, (), "Unsupported checkpoint version"),
                ({**data, "checkpoint_sha256": "invalid"}, ("--publish",), "Saved measurement changed")):
            with self.subTest(options=options):
                batch.write_text(json.dumps(changed))
                before = batch.read_bytes()

                # When regrading an unsupported checkpoint or publishing a corrupt one.
                result = self.fixture.invoke("--collect", root, *options)

                # Then the CLI rejects it and preserves both the checkpoint and publication.
                self.assertEqual(1, result.returncode, result.stderr)
                self.assertIn(error, result.stderr)
                self.assertEqual(before, batch.read_bytes())
                self.assertEqual(snapshot, self.fixture.published.read_bytes())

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

    def test_explicit_invocation_only_names_the_skill_in_the_treatment(self):
        # Given one skill case with an explicit-only policy in a temporary checkout.
        self.fixture.use_decision_cases(RULE_CASE, "define-task/refinement.json")
        policy = self.fixture.repo / "skills/define-task/agents/openai.yaml"
        policy.write_text("policy:\n  allow_implicit_invocation: false\n")
        self.fixture.commit()
        # When running this suite against the local stub.
        result = self.fixture.invoke("--live", "--suite", "define-task")
        self.assertEqual(0, result.returncode, result.stderr)
        # Then neither control receives the invocation, even during offline regrading.
        calls = self.fixture.calls()
        self.assertEqual(3, len(calls))
        self.assertEqual(1, sum(bool(call["skills"]) for call in calls))
        for call in calls:
            self.assertEqual(bool(call["skills"]), call["prompt"].startswith("$define-task\n\n"))
        raw = next(s[10:] for s in result.stdout.splitlines() if s.startswith("Raw runs: "))
        self.assertEqual(0, self.fixture.invoke("--collect", raw).returncode)

    def test_complete_comparison_isolates_each_condition_and_regrades_without_the_client(self):
        # Given one case per condition set, a stub returning empty answers, and existing output files.
        self.fixture.use_decision_cases(*SMALL_CATALOG)
        wallet_report = self.fixture.repo / "tests/evals/readme.md"
        with wallet_report.open("a") as report:
            report.write("\nCurated Wallet report update.\n")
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
        self.assertEqual(5, len(calls))
        for key in ("project", "home", "codex"):
            self.assertEqual(len(calls), len({c[key] for c in calls}))
        for call in calls:
            self.assertEqual([], call["leaks"])
            self.assertEqual([], call["personal_files"])
            self.assertTrue({"read-only", "--ignore-user-config", "agents.enabled=false",
                             'web_search="disabled"'} <= set(call["args"]))
            self.assertFalse(Path(call["codex"]).exists())
        # And only the intended configuration changes between matching prompts.
        cases = self.fixture.repo / "tests/evals/cases/decisions"
        for name in SMALL_CATALOG:
            path = cases / name
            with self.subTest(case=name):
                case = json.loads(path.read_text())
                suite = path.parent.name
                matched = [c for c in calls if case["prompt"] in c["prompt"]]
                control = next(c["prompt"] for c in matched if not c["skills"])
                self.assertEqual({control}, {call["prompt"] for call in matched})
                self.assertTrue(all(c["sources"] == case["sources"] for c in matched))
                plain = ["sources"]
                rules = sorted(plain + ["AGENTS.md", "rules", "config"])
                expected = [plain, rules]
                if suite != "rules":
                    expected.append(sorted(rules + ["skills", ".agents"]))
                    skill, = [c for c in matched if c["skills"]]
                    self.assertEqual({suite: True}, skill["skills"])
                self.assertCountEqual(expected, [c["contents"] for c in matched])
        self.assertEqual(5, run.stdout.count("| 0 | fail |"))
        self.assertEqual(5, run.stdout.count("| 38 |"))
        report = self.fixture.published.read_bytes()
        # When collecting stored evidence without a participant.
        raw, = [s.removeprefix("Raw runs: ") for s in run.stdout.splitlines() if s.startswith("Raw runs: ")]
        (self.fixture.bin / "codex").unlink()
        replay = self.fixture.invoke("--collect", raw)
        # Then failed answers retain their scores and collection cannot advance the trend.
        self.assertEqual(0, replay.returncode, replay.stderr)
        self.assertEqual(5, replay.stdout.count("| 0 | fail |"))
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

    def test_failed_runs_preserve_verified_rows_from_a_subset(self):
        # Given a completed rules-only measurement in a catalog with another suite.
        self.fixture.use_decision_cases(*SMALL_CATALOG)
        subset = self.fixture.invoke("--live", "--suite", "rules")
        # Then only the selected attempts appear in the new report.
        self.assertEqual(0, subset.returncode, subset.stderr)
        self.assertEqual(2, len(self.fixture.calls()))
        results = json.loads(self.fixture.invoke("results", "--show").stdout)
        self.assertTrue(self.fixture.latest.is_file())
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
                display = self.fixture.invoke("results", "--show")
                self.assertEqual(0, display.returncode, display.stderr)
                updated = json.loads(display.stdout)
                self.assertEqual({key: value["rows"] for key, value in results.items()},
                                 {key: value["rows"] for key, value in updated.items() if value["rows"]})
                self.assertTrue(any(value["partials"] for value in updated.values()))
                (self.fixture.bin / marker).unlink()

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
        self.fixture.use_decision_cases(RULE_CASE, "define-task/refinement.json")
        executable = self.fixture.bin / "codex"
        program = executable.read_text().replace(
            '    if (directory / "fail").exists():',
            '    if len(list((directory / "calls").iterdir())) == 2:\n'
            '        os.kill(os.getppid(), 2)\n'
            '        return 130\n'
            '    if (directory / "fail").exists():',
        )
        executable.write_text(program)
        # A shell can start background workers with SIGINT ignored. Restore the
        # normal Python handler only in the evaluator that receives this signal.
        wrapper = """import runpy
import signal
import sys
signal.signal(signal.SIGINT, signal.default_int_handler)
sys.argv[0] = "tests/evals_runner/evaluate.py"
runpy.run_path(sys.argv[0], run_name="__main__")
"""
        result = self.fixture.run_python("-c", wrapper, "--live", "--suite", "define-task")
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
        self.fixture.use_decision_cases(RULE_CASE, "deliver-task/review-recovery.json")
        suite = ("--suite", "deliver-task", "--effort", "low")
        default = self.fixture.invoke("--live", *suite)
        self.assertEqual(0, default.returncode, default.stderr)
        for model in ("custom-one", "custom-two"):
            published = self.fixture.invoke("--live", *suite, "--model", model)
            self.assertEqual(0, published.returncode, published.stderr)
        self.assertEqual(9, len(self.fixture.calls()))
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
        self.assertEqual(12, len(self.fixture.calls()))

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
        self.assertEqual(15, len(self.fixture.calls()))

    def test_client_default_effort_has_repeat_deltas_without_grid_ranking(self):
        self.fixture.use_decision_cases(RULE_CASE, "deliver-task/review-recovery.json")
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
        self.assertEqual(9, len(self.fixture.calls()))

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
        self.fixture.use_decision_cases(RULE_CASE, "define-task/refinement.json", "define-task/parallel-branches.json")
        wallet_report = self.fixture.latest.with_name("readme.md")
        curated = b"# Latest Wallet workflow comparison\n"
        wallet_report.write_bytes(curated)

        def assert_wallet_report_preserved():
            readmes = [path.name for path in wallet_report.parent.iterdir()
                       if path.name.casefold() == wallet_report.name]
            self.assertEqual([wallet_report.name], readmes)
            self.assertEqual(curated, wallet_report.read_bytes())

        live = self.fixture.invoke("--live", "--suite", "define-task")
        self.assertEqual(0, live.returncode, live.stderr)
        assert_wallet_report_preserved()
        raw, = [line.removeprefix("Raw runs: ") for line in live.stdout.splitlines() if line.startswith("Raw runs: ")]
        original = self.fixture.published.read_bytes()
        (self.fixture.bin / "codex").unlink()
        replay = self.fixture.invoke("--collect", raw, "--publish")
        self.assertEqual(0, replay.returncode, replay.stderr)
        assert_wallet_report_preserved()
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
        page = self.fixture.latest
        contents = page.read_bytes()
        self.assertIn(b"best setting unverified", contents)
        assert_wallet_report_preserved()
        snapshot = self.fixture.published.read_bytes()
        page.unlink()
        result = self.fixture.invoke("results", "--render")
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(contents, page.read_bytes())
        assert_wallet_report_preserved()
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

    def test_retired_workflow_command_cannot_invoke_a_participant(self):
        rejected = self.fixture.invoke("workflow", "plan")

        self.assertNotEqual(0, rejected.returncode)
        self.assertIn("unrecognized arguments", rejected.stderr)
        self.assertEqual([], self.fixture.calls())
