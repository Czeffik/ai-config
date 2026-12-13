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
        self.assertTrue(rates.is_file())
        return {"routing": "pass", "tokens": 200, "cost_usd": "1" if len(team) == 1 else "0.5",
                "roles": [], "accounting_error": None, "skill_loaded": len(team) > 1, "gaps": []}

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

    def compare(self):
        # Keep version lookup and batch creation local, without replacing Git or temporary client homes.
        with patch.object(delivery, "tempfile") as tmp, patch.object(delivery, "subprocess", wraps=subprocess) as cli:
            tmp.mkdtemp.return_value = str(self.batch)
            cli.check_output.return_value = "Fixture CLI"
            return main(["delivery", "--live", "--image", "fixture"])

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
