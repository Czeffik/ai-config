"""Exercise the delivery protocol with private Git repositories and offline client doubles."""

from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import delivery
import delivery_project
import decision_inputs
import java_delivery as java
import model_settings
from delivery_project import FIXTURE, git, write_json
from delivery_report import collect, verdict
from delivery_review import PROCESS_CRITERIA, RUBRIC
from evaluate import main


class ShuttleComparison(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.batch = self.root / "batch"
        self.batch.mkdir()
        self.commands = []
        self.preflight = self.enterContext(patch.object(delivery, "preflight", return_value="image-id"))
        self.login = self.enterContext(patch.object(delivery, "login", return_value=None))
        self.enterContext(patch.object(delivery, "measured_revision", return_value="fixture"))
        self.enterContext(patch.object(delivery, "run_client", side_effect=self.participant))
        self.routing = self.enterContext(patch.object(delivery, "observe", side_effect=self.observe))
        self.grader = self.enterContext(patch.object(delivery, "run_checks", side_effect=self.grade))
        self.enterContext(redirect_stdout(io.StringIO()))

    def participant(self, command, project, env, request, out, err):
        self.commands.append(command)
        self.assertIn("--approve-for-me", command)
        self.assertIn("sandbox_workspace_write.network_access=false", command)
        self.assertNotIn("--dangerously-bypass-approvals-and-sandbox", command)
        self.assertNotIn("CODEX_THREAD_ID", env)
        self.assertTrue(Path(env["CODEX_HOME"]).is_dir())
        self.assertEqual(request, (project.parent / "prompt.txt").read_text())
        self.assertFalse((project / "acceptance.py").exists())
        self.assertFalse((project / "reference.py").exists())
        out.write("Fixture trace\n")
        shutil.copyfile(FIXTURE / "reference.py", project / "shuttle.py")
        git(project, "commit", "-qam", "Submit offline fixture")
        (project.parent / "answer.txt").write_text("Fixture handoff")
        return 0

    def observe(self, directory, home, team, effort, rates):
        self.assertTrue(home.is_dir())
        self.assertEqual("medium", effort)
        prices = json.loads(rates.read_text())["openai"]
        return {"routing": "pass", "tokens": 200, "cost_usd": "1" if len(team) == 1 else "0.5",
                "roles": [], "accounting_error": None, "skill_loaded": len(team) > 1, "gaps": [],
                "price_basis": prices["basis"], "rates_usd_per_million": prices["rates"]}

    def grade(self, snapshot, image, directory):
        self.assertEqual("image-id", image)
        self.assertFalse((snapshot / ".git").exists())
        self.assertFalse((snapshot / "rules").exists())
        self.assertEqual((FIXTURE / "reference.py").read_text(), (snapshot / "shuttle.py").read_text())
        checks = {}
        for name, count in (("public", 2), ("hidden", 7), ("submitted", 5)):
            log = name + ".log"
            (directory / log).write_text("Fixture results")
            checks[name] = {"log": log, "total": count, "passed": count,
                            "status": "reported" if name == "submitted" else "pass"}
        return checks

    def compare(self, *selection):
        # Keep version lookup and batch creation local, without replacing Git or temporary client homes.
        with patch.object(delivery, "tempfile") as tmp, patch.object(delivery, "subprocess", wraps=subprocess) as cli:
            tmp.mkdtemp.return_value = str(self.batch)
            cli.CalledProcessError = subprocess.CalledProcessError
            cli.check_output.return_value = "Fixture CLI"
            return main(["delivery", "--live", "--image", "fixture", *selection])

    def test_explicit_delivery_publication_promotes_a_late_review_and_replays(self):
        from report_store import publish, show

        # Given a delivered candidate with an isolated report directory and no independent verdict.
        directory = self.root / "published"
        self.enterContext(patch.object(delivery, "measured_revision", return_value="a" * 40))
        self.enterContext(patch.object(delivery, "publish", side_effect=lambda items: publish(items, directory)))
        rates = self.root / "rates.json"
        write_json(rates, {"openai": {"basis": "Fixture API prices", "as_of": "2026-12-23",
                                     "rates": {"gpt-6.3-astra": {"uncached_input": "8",
                                                                "cached_input": "0.4", "output": "40"}},
                                     "effective_dates": {"gpt-6.3-astra": "2026-12-13"}}})
        self.assertEqual(0, self.compare("--variant", "A", "--rates-file", str(rates), "--publish"))
        scope = "delivery/implement-change/shuttle"
        original, = show(scope, directory)[scope]["partials"]
        uid = original["uid"]
        self.assertEqual("unverified", original["status"])
        self.assertIsNone(original["score"])
        self.assertEqual("1", original["usd"])
        self.assertEqual("2026-12-23", original["details"]["price_date"])
        rate, = original["details"]["rates"]
        self.assertEqual("2026-12-13", rate["price_date"])

        # When a late review has been saved, a bare collect leaves publication unchanged.
        path, = self.batch.glob("reviews/*/assessment.json")
        form = json.loads(path.read_text())
        form.update(reviewer="private assessor", independent=True)
        for key in RUBRIC.keys() - set(PROCESS_CRITERIA):
            form["criteria"][key] = {"status": "pass", "evidence": "Private review findings"}
        write_json(path, form)
        command = ["delivery", "--collect", str(self.batch)]
        before = (directory / "latest.json").read_bytes()
        self.assertEqual(0, main(command))
        self.assertEqual(before, (directory / "latest.json").read_bytes())

        # Then explicit collection upgrades the same observation without another participant call.
        self.assertEqual(0, main([*command, "--publish"]))
        canonical = (directory / "latest.json").read_bytes()
        self.assertNotIn(b"private assessor", canonical)
        self.assertNotIn(b"Private review findings", canonical)
        scope_data = show(scope, directory)[scope]
        self.assertFalse(scope_data["partials"])
        self.assertEqual(uid, scope_data["rows"][0][0]["uid"])
        self.assertEqual("pass", scope_data["rows"][0][0]["status"])
        self.assertEqual(0, main([*command, "--publish"]))
        self.assertEqual(canonical, (directory / "latest.json").read_bytes())
        self.assertEqual(1, len(self.commands))

    def test_java_trial_runs_only_c_and_replays_its_architecture_and_wallet_review(self):
        # Given a disposable participant with the project starter but no hidden grading inputs.
        def candidate(command, project, env, request, out, err):
            self.commands.append(command)
            self.assertIn("$implement-change", request)
            self.assertIn("refund", (project / "TASK.md").read_text())
            for name in ("ArchitectureChecks.java", "HiddenChecks.java", "SubmissionTests.java"):
                self.assertFalse(list(project.rglob(name)))
            shutil.copytree(java.FIXTURE / "reference", project, dirs_exist_ok=True)
            git(project, "add", "src")
            git(project, "commit", "-qm", "Deliver the wallet release")
            (project.parent / "answer.txt").write_text("Wallet delivery")
            return 0

        def grade(snapshot, image, directory):
            self.assertTrue((snapshot / "src/test/java/SubmissionTests.java").is_file())
            checks = {}
            for suite, total in java.TOTALS.items():
                log = suite + ".log"
                (directory / log).write_text("Offline receipt")
                checks[suite] = dict(passed=total, total=total, log=log,
                                     status="reported" if suite == "submitted" else "pass")
            checks["architecture"]["rules"] = dict.fromkeys(java.RULES, "pass")
            return checks

        # When selecting a single paid configuration against offline doubles.
        with patch.object(delivery, "run_client", side_effect=candidate), \
                patch.object(java, "preflight", return_value="java-image"), \
                patch.object(java, "run_checks", side_effect=grade):
            self.assertEqual(0, self.compare("--project", "java", "--variant", "C", "--effort", "medium"))
        # Then just one team runs. The packet and report remain specific to Java.
        self.assertEqual(1, len(self.commands))
        self.preflight.assert_not_called()
        self.grader.assert_not_called()
        batch_path = self.batch / "delivery.json"
        batch = json.loads(batch_path.read_text())
        self.assertEqual(["C"], list(batch["teams"]))
        packet = self.batch / "reviews" / batch["runs"][0]["candidate"]
        self.assertIn("WalletPort", (packet / "RUBRIC.md").read_text())
        form = json.loads((packet / "assessment.json").read_text())
        for key in RUBRIC.keys() - set(PROCESS_CRITERIA):
            form["criteria"][key] = {"status": "pass", "evidence": "Offline stub"}
        write_json(packet / "assessment.json", dict(form, reviewer="test", independent=True))
        report = collect(self.batch)
        for text in ("Single variant", "12/12 pass", "domain_fields", "workflow", "reported | pass"):
            self.assertIn(text, report)
        self.assertNotIn("estimated cost vs A", report)
        for replacement in ("shuttle", None):
            write_json(batch_path, {**batch, "project": replacement})
            with self.assertRaises(ValueError):
                collect(self.batch)

    def test_architecture_failure_or_missing_evidence_cannot_be_overridden_by_review(self):
        # Given a reviewed Java delivery with all business checks passing.
        checks = {name: {"status": "pass"} for name in java.TOTALS}
        checks["submitted"]["status"] = "reported"
        result = dict(project="java", exit_code=0, checks=checks, clean=True, omitted=0, commits=2,
                      inputs_intact=True, hashes={"answer.txt": "fixture"}, routing="pass")
        review = {k: {"status": "pass"} for k in RUBRIC}
        # When architecture evidence is absent or contains a violation, then it cannot pass.
        self.assertEqual("unverified", verdict(result, review))
        checks["architecture"]["rules"] = dict.fromkeys(java.RULES, "pass")
        self.assertEqual("pass", verdict(result, review))
        checks["architecture"]["rules"]["domain_io"] = "fail"
        self.assertEqual("fail", verdict(result, review))

    def test_preview_and_offline_image_check_never_launch_codex(self):
        # Given two distinct efforts.
        with redirect_stdout(io.StringIO()) as output:
            main(["delivery", "--plan", "--effort", "low", "--effort", "high"])
        # Then all four teams appear twice and no preflight is required.
        self.assertIn("8 coordinator sessions", output.getvalue())
        self.preflight.assert_not_called()
        self.assertFalse(self.commands)
        # When checking local Docker with an unusable image, stop before any credential lookup.
        self.preflight.side_effect = ValueError("No image")
        with self.assertRaises(ValueError):
            main(["delivery", "--check-image", "--image", "missing"])
        self.login.assert_not_called()

    def test_effort_mapping_controls_the_delivery_client_and_every_nested_role(self):
        # Given a mapping and provider overrides that differ from the benchmark.
        repo = self.root / "settings"
        path = repo / "config/models.json"
        path.parent.mkdir(parents=True)
        for directory in ("rules", "skills"):
            (repo / directory).symlink_to(model_settings.REPO / directory)
        config = model_settings.load_config()
        config["efforts"]["openai"]["codex"] = {"medium": "fixture-medium"}
        config["provider_overrides"]["openai"] = {
            "roles": {"implement-change": {"implementer": {"tier": "frontier", "effort": "high"}}},
        }
        write_json(path, config)
        self.enterContext(patch.object(model_settings, "REPO", repo))
        self.enterContext(patch.object(delivery_project, "REPO", repo))

        def candidate(command, project, env, request, out, err):
            self.assertIn('model_reasoning_effort="fixture-medium"', command)
            self.assertIn("all at fixture-medium effort", request)
            settings = json.loads((project / "config/models.json").read_text())
            resolver = model_settings.selection
            result = resolver.resolve_team(resolver.TeamSelection(settings, "openai", skill="implement-change"))
            self.assertEqual(delivery_project.TEAM_TIERS["D"], {member.role: member.tier for member in result.selected})
            self.assertEqual({"fixture-medium"}, {member.effort for member in result.selected})
            self.assertEqual({"medium"}, {member.portable_effort for member in result.selected})
            return self.participant(command, project, env, request, out, err)

        def observe(directory, home, team, effort, rates):
            self.assertEqual("fixture-medium", effort)
            return self.observe(directory, home, team, "medium", rates)

        # When planning a live call with unsupported effort, stop before local client setup.
        with self.assertRaisesRegex(ValueError, "Unsupported effort 'high'"):
            self.compare("--variant", "D", "--effort", "high")
        config["efforts"]["openai"]["codex"]["high"] = "fixture-medium"
        write_json(path, config)
        with self.assertRaisesRegex(ValueError, "distinct Codex efforts"):
            self.compare("--variant", "D", "--effort", "medium", "--effort", "high")
        self.preflight.assert_not_called()
        self.login.assert_not_called()
        self.assertEqual([], self.commands)

        # Then the mapped configuration completes with one offline participant and replays unchanged.
        self.routing.side_effect = observe
        with patch.object(delivery, "run_client", side_effect=candidate):
            self.assertEqual(0, self.compare("--variant", "D"))
        self.assertEqual(1, len(self.commands))
        batch = json.loads((self.batch / "delivery.json").read_text())
        self.assertEqual(["medium"], batch["efforts"])
        self.assertEqual({"medium": "fixture-medium"}, batch["effort_map"])
        self.assertEqual((self.batch / "summary.md").read_text(), collect(self.batch))

    def test_offline_double_exercises_all_teams_and_binds_final_review_to_the_packet(self):
        # Given four independent runs against the same trusted fixture.
        self.assertEqual(0, self.compare())
        self.assertEqual(4, len(self.commands))
        self.assertEqual([True, True, False, False], ["agents.enabled=false" in cmd for cmd in self.commands])
        # When no assessment has been recorded, then no winner or cost comparison is implied.
        before = (self.batch / "summary.md").read_text()
        self.assertEqual(before, collect(self.batch))
        self.assertNotIn("estimated cost vs A", before)
        self.assertEqual(4, before.count("reported | unverified"))
        # When independent reviewers supply evidence for the product criteria.
        for packet in (self.batch / "reviews").iterdir():
            path = packet / "assessment.json"
            form = json.loads(path.read_text())
            form.update(reviewer="independent fixture", independent=True)
            form["criteria"] = {name: {"status": "pass", "evidence": "Verified " + name}
                                for name in RUBRIC if name not in PROCESS_CRITERIA}
            write_json(path, form)
        # Then only offline collection changes the displayed comparison.
        with redirect_stdout(io.StringIO()) as output:
            self.assertEqual(0, main(["delivery", "--collect", str(self.batch)]))
        self.assertIn("C medium · -50.0% estimated cost vs A", output.getvalue())
        self.assertEqual(4, len(self.commands))
        self.assertEqual(before, (self.batch / "summary.md").read_text())
        # And later changes to a patch, record or log cannot be accepted.
        run = self.batch / "runs" / packet.name
        for path in (packet / "changes.patch", run / "hidden.log", run / "result.json"):
            original = path.read_bytes()
            path.write_bytes(original + b" ")
            with self.assertRaises(ValueError):
                collect(self.batch)
            path.write_bytes(original)

    def test_incomplete_team_stops_further_calls_and_keeps_partial_evidence(self):
        # Given an unverified participant.
        self.routing.side_effect = lambda *args: {**self.observe(*args), "routing": "unverified"}
        # When launching a batch, then further paid work stops.
        with self.assertRaisesRegex(ValueError, "routing"):
            self.compare()
        self.assertEqual(1, len(self.commands))
        self.assertIn("Incomplete batch", collect(self.batch))
        self.assertFalse((self.batch / "summary.md").exists())

    def test_interrupted_first_attempt_is_registered_and_collects_without_grading(self):
        # Given the client is interrupted before it returns usage or a submission.
        self.enterContext(patch.object(delivery, "run_client", side_effect=KeyboardInterrupt))
        # When delivery is interrupted, the pre-registered attempt remains inspectable offline.
        with self.assertRaises(KeyboardInterrupt):
            self.compare("--variant", "A")
        batch = json.loads((self.batch / "delivery.json").read_text())
        self.assertEqual("interrupted", batch["runs"][0]["state"])
        self.assertEqual("KeyboardInterrupt", batch["runs"][0]["interruption"])
        report = collect(self.batch)
        self.assertIn("Incomplete batch", report)
        self.assertIn("interrupted at delivery", report)
        self.assertIn("total cost is unknown", report)
        self.assertIn("## Incomplete attempts", report)

    def test_timeout_preserves_partial_trace_and_unknown_cost(self):
        # Given a timeout after opening the client logs.
        self.enterContext(patch.object(delivery, "run_client", side_effect=subprocess.TimeoutExpired("codex", 1)))
        with self.assertRaises(subprocess.TimeoutExpired):
            self.compare("--variant", "A")
        receipt = json.loads((self.batch / "delivery.json").read_text())["runs"][0]
        self.assertEqual("interrupted", receipt["state"])
        run = self.batch / "runs" / receipt["candidate"]
        self.assertIn("trace.jsonl", receipt["evidence"])
        self.assertTrue((run / "run.json").is_file())
        self.assertIsNone(receipt["cost_usd"])
        self.assertIn("unknown", collect(self.batch).lower())

    def test_timeout_keeps_scoped_child_usage_before_the_isolated_home_is_removed(self):
        from test_delivery_team import Session, TEAM

        # Given real linked session rows and rollout records inside a disposable home.
        def participant(command, project, env, request, out, err):
            home = Path(env["CODEX_HOME"])
            self.saved_home = home
            session = Session(home)
            session.add("implementer", TEAM["implementer"])
            session.event("implementer", {"type": "message", "content": "private text"})
            session.db.rename(home / "state_5.sqlite")
            out.write('{"type":"thread.started","thread_id":"root"}\n')
            raise subprocess.TimeoutExpired("codex", 1)

        # When the coordinator stops before the final trace event.
        self.enterContext(patch.object(delivery, "run_client", side_effect=participant))
        with self.assertRaises(subprocess.TimeoutExpired):
            self.compare("--variant", "C")
        # Then the temporary home is gone and scoped counters survive without raw messages.
        self.assertFalse(self.saved_home.exists())
        path, = self.batch.glob("runs/*/partial-usage.json")
        partial = json.loads(path.read_text())
        self.assertIsNone(partial["cost_usd"])
        self.assertEqual("/root/implementer", partial["roles"][1]["role"])
        self.assertEqual(30, partial["roles"][1]["observed_tokens"]["input_tokens"])
        self.assertNotIn("private text", path.read_text())

    def test_collection_handles_preparation_crash_before_starter_is_recorded(self):
        self.enterContext(patch.object(delivery, "prepare", side_effect=KeyboardInterrupt))
        with self.assertRaises(KeyboardInterrupt):
            self.compare("--variant", "A")
        report = collect(self.batch)
        self.assertIn("preparation incomplete", report)
        self.assertIn("interrupted at preparing", report)

    def test_interruption_after_launch_preserves_reconciled_usage_without_comparison(self):
        # Given the grader stops after the participant has finished.
        self.grader.side_effect = KeyboardInterrupt
        # When collecting the interrupted batch offline.
        with self.assertRaises(KeyboardInterrupt):
            self.compare()
        report = collect(self.batch)
        # Then the recorded cost survives without a product or savings claim.
        self.assertIn("interrupted at grading", report)
        self.assertIn("Recorded team cost is 1 USD", report)
        self.assertNotIn("estimated cost vs A", report)
        self.assertEqual(1, len(self.commands))

    def test_checkout_change_during_trusted_checks_excludes_candidate(self):
        # Given real Git provenance for a delivery test run and a grader that edits measured inputs.
        repo = self.root / "benchmark"
        rules = repo / "rules"
        rules.mkdir(parents=True)
        measured = rules / "fixture.md"
        measured.write_text("Committed rule")
        git(repo, "init", "-q")
        git(repo, "add", ".")
        git(repo, "commit", "-qm", "Start fixture")
        self.enterContext(patch.object(decision_inputs, "REPO", repo))
        self.enterContext(patch.object(delivery, "measured_revision", decision_inputs.measured_revision))
        publish = self.enterContext(patch.object(delivery, "publish"))

        def grade(snapshot, image, directory):
            checks = self.grade(snapshot, image, directory)
            measured.write_text("Changed while grading")
            return checks

        self.grader.side_effect = grade

        # When trusted grading finishes after the measured rule has changed.
        with self.assertRaisesRegex(ValueError, "measured checkout changed"):
            self.compare("--variant", "A", "--publish")

        # Then the invalid candidate is retained privately and cannot be published later.
        publish.assert_not_called()
        receipt, = json.loads((self.batch / "delivery.json").read_text())["runs"]
        self.assertEqual("invalid", receipt["state"])
        self.assertFalse((self.batch / "runs" / receipt["candidate"] / "result.json").exists())
        git(repo, "restore", "rules/fixture.md")
        with self.assertRaisesRegex(ValueError, "measured checkout changed"):
            main(["delivery", "--collect", str(self.batch), "--publish"])
        publish.assert_not_called()

    def test_confirmed_failures_and_missing_evidence_survive_positive_assessment(self):
        # Given positive judgments but one failed trusted probe.
        checks = {"hidden": {"status": "fail"}, "public": {"status": "pass"}, "submitted": {"status": "reported"}}
        result = dict(exit_code=0, checks=checks, clean=True, omitted=0, commits=2, inputs_intact=True,
                      hashes={"answer.txt": "fixture"}, routing="pass")
        review = {k: {"status": "pass"} for k in RUBRIC}
        # Then the external assessment cannot override a failure, missing files or unknown setup.
        self.assertEqual("fail", verdict(result, review))
        checks["hidden"]["status"] = "pass"
        self.assertEqual("unverified", verdict({**result, "omitted": 1}, review))
        self.assertEqual("fail", verdict({**result, "clean": False}, review))
        checks["submitted"]["status"] = "unverified"
        self.assertEqual("unverified", verdict(result, review))
        checks["public"]["status"] = "error"
        self.assertEqual("error", verdict(result, review))


class ParticipantTimeout(unittest.TestCase):
    def test_timeout_stops_the_process_group_before_any_snapshot(self):
        # Given a stuck session with descendants.
        with patch.object(subprocess, "Popen") as start, patch.object(delivery.os, "killpg") as stop:
            process = start.return_value.__enter__.return_value
            process.pid = 1234
            process.communicate.side_effect = subprocess.TimeoutExpired("stub", 1)
            # When the deadline expires, then the owned group is stopped and the error propagates.
            with self.assertRaises(subprocess.TimeoutExpired):
                delivery.run_client(["stub"], ".", {}, "task", None, None)
            self.assertTrue(start.call_args.kwargs["start_new_session"])
            stop.assert_called_once_with(1234, signal.SIGKILL)
            process.wait.assert_called_once_with(timeout=10)
