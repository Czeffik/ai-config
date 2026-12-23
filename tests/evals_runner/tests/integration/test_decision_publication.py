"""Publish real runner receipts offline with a scripted Codex client."""

import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from domain.metric_fields import thaw_metrics
from domain.report_data import decode
from functional.test_decision_matrix import MatrixFixture


ARCHITECTURE = ("--suite", "rules", "--case", "architecture", "--tier", "standard", "--effort", "low")


class DecisionPublication(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        base = Path(directory.name).resolve()
        self.fixture = MatrixFixture(base)
        self.directory = base / "reports"
        self.latest = self.directory / "latest.json"
        self.publish = ("--publish", "--publish-dir", self.directory)
        self.stub = self.fixture.bin / "codex"

    def snapshot(self):
        return decode(self.latest.read_text())[0]

    def test_scoped_live_publication_deltas_and_offline_replay(self):
        # Given verified usage with a defensible short-context price.
        self.stub.write_text(self.stub.read_text().replace('"input_tokens": 31',
                                                          '"input_tokens": 31, "cached_input_tokens": 7'))
        skill = ("--suite", "deliver-task", "--tier", "standard", "--effort", "low")
        refused = self.fixture.invoke("--plan", *skill, *self.publish)
        self.assertEqual(2, refused.returncode, refused.stderr)
        self.assertFalse(self.latest.exists())

        # When publishing a skill comparison and then one selected case.
        first = self.fixture.invoke("--live", *skill, *self.publish)
        self.assertEqual(0, first.returncode, first.stderr)
        prior = {row.observation.uid: row.observation for row in self.snapshot().rows}
        self.assertEqual(6, len(prior))
        second = self.fixture.invoke("--live", *skill, "--case", "review-recovery", *self.publish)
        self.assertEqual(0, second.returncode, second.stderr)
        current = self.snapshot()

        # Then just the selected case is refreshed with measured repeat deltas and scoped metrics.
        self.assertEqual(6, len(current.rows))
        selected = [row for row in current.rows if row.observation.task == "deliver-task/review-recovery"]
        self.assertEqual({"plain", "rules", "skill"}, {row.observation.condition for row in selected})
        for row in selected:
            self.assertIn(row.previous_run.uid, prior)
            self.assertEqual(0, row.previous_run.score)
            self.assertEqual(0, row.previous_run.usd)
            item = row.observation
            details = thaw_metrics(item.details)
            self.assertEqual(38, details["tokens"])
            self.assertEqual(24, details["usage"]["uncached_input_tokens"])
            self.assertEqual("decision-v1", details["rubric"])
            self.assertEqual(100, sum(check["weight"] for check in details["checks"]))
            self.assertEqual("estimated", details["price_kind"])
        self.assertTrue(all(row.observation.uid in prior for row in current.rows if row not in selected))
        self.assertNotIn("PRIVATE_MARKER", self.latest.read_text())
        self.assertIn("latest.json", (self.directory / "skills.md").read_text())

        # When regrading alone, replaying explicitly or supplying altered private evidence.
        root = self.fixture.batch(second)
        self.stub.unlink()
        saved = self.latest.read_bytes()
        for flags in ((), self.publish):
            replay = self.fixture.invoke("--collect", root, *flags)
            self.assertEqual(0, replay.returncode, replay.stderr)
            self.assertEqual(saved, self.latest.read_bytes())
        trace = root / "001/001/trace.jsonl"
        trace.write_text(trace.read_text() + "\n")
        rejected = self.fixture.invoke("--collect", root, *self.publish)

        # Then there are no new model calls, snapshot bytes or unverified replacements.
        self.assertEqual(2, rejected.returncode, rejected.stderr)
        self.assertIn("trace or answer changed", rejected.stderr)
        self.assertEqual(saved, self.latest.read_bytes())
        self.assertEqual(9, len(self.fixture.calls()))

    def test_failed_live_call_publishes_completed_rows_and_keeps_retry_usage_separate(self):
        # Given a client that fails on the second control.
        self.stub.write_text(self.stub.read_text().replace('if (directory / "fail").exists():',
                             'if (directory / "fail").exists() and Path.cwd().parent.name == "002":'))
        marker = self.fixture.bin / "fail"
        marker.touch()

        # When the selected run stops after the failure.
        failed = self.fixture.invoke("--live", *ARCHITECTURE, *self.publish)
        self.assertEqual(2, failed.returncode, failed.stderr)
        root = self.fixture.batch(failed)
        before = self.snapshot()
        complete, = before.rows
        partial, = before.partials
        saved = self.latest.read_bytes()
        self.assertEqual(("plain", "rules"), (complete.observation.condition, partial.condition))
        self.assertIsNone(partial.score)
        self.assertIsNone(complete.observation.usd)
        self.assertEqual(1, thaw_metrics(partial.details)["segments"][0]["failures"])

        # When replaying partial evidence offline and resuming its private batch with permission to retry.
        replay = self.fixture.invoke("--collect", root, *self.publish)
        self.assertEqual(0, replay.returncode, replay.stderr)
        self.assertEqual(saved, self.latest.read_bytes())
        marker.unlink()
        resumed = self.fixture.invoke("--live", "--resume", root, "--retry-incomplete", *self.publish)
        self.assertEqual(0, resumed.returncode, resumed.stderr)

        # Then the original control is reused, the failed receipt remains, and one new grade replaces the partial.
        after = self.snapshot()
        self.assertEqual((), after.partials)
        unchanged, completed = after.rows
        self.assertEqual(complete, unchanged)
        self.assertEqual(partial.uid, completed.observation.uid)
        meters = thaw_metrics(completed.observation.details)
        self.assertEqual(2, meters["attempts"])
        self.assertEqual(2, len(meters["segments"]))
        self.assertIsNone(completed.observation.usd)
        self.assertEqual(3, len(self.fixture.calls()))

        # When a genuine bound archive disappears after a successful retry.
        before_replay = self.latest.read_bytes()
        archive, = (root / "001").glob("interrupted-002-*")
        archive.rename(root / "removed-archive")
        rejected = self.fixture.invoke("--collect", root, *self.publish)

        # Then replay cannot remove known prior attempt evidence.
        self.assertIn("Retry archive inventory changed", rejected.stderr)
        self.assertEqual(before_replay, self.latest.read_bytes())

    def test_interrupt_drains_started_calls_and_publishes_only_evidenced_controls(self):
        # Given an interrupt while the scheduler waits for its first active client.
        self.stub.write_text(self.stub.read_text().replace('"input_tokens": 31',
                                                          '"input_tokens": 31, "cached_input_tokens": 7'))
        driver = """
import sys
import infrastructure.matrix_run as matrix_run
from interfaces.decision_matrix import main
real_wait = matrix_run.wait
def interrupt_once(*args, **kwargs):
    matrix_run.wait = real_wait
    raise KeyboardInterrupt
matrix_run.wait = interrupt_once
sys.exit(main(sys.argv[1:]))
"""

        # When running the real CLI and store with that interruption.
        run = subprocess.run([sys.executable, "-B", "-c", driver, "--live", *ARCHITECTURE, *self.publish],
                             cwd=self.fixture.repo, env={**self.fixture.env, "PYTHONPATH": "tests/evals_runner/src"},
                             text=True, capture_output=True, timeout=30)

        # Then the active call finishes and only its control is published.
        self.assertEqual(2, run.returncode, run.stderr)
        self.assertIn("Interrupted", run.stderr)
        self.assertEqual(1, len(self.fixture.calls()))
        snapshot = self.snapshot()
        row, = snapshot.rows
        self.assertEqual("plain", row.observation.condition)
        self.assertEqual((), snapshot.partials)

        # When an unwritten next slot gains an unbound folder.
        root = self.fixture.batch(run)
        fabricated = root / "001/002"
        fabricated.mkdir()
        original = self.latest.read_bytes()
        for flags in (("--collect", root), ("--live", "--resume", root, "--retry-incomplete")):
            rejected = self.fixture.invoke(*flags, *self.publish)
            self.assertIn("Unbound attempt directory", rejected.stderr)
            self.assertEqual(original, self.latest.read_bytes())
        self.assertEqual(1, len(self.fixture.calls()))
        self.assertFalse(list((root / "001").glob("interrupted-*")))

        # Then removing the unbound folder enables the one outstanding attempt at its measured price.
        fabricated.rmdir()
        resumed = self.fixture.invoke("--live", "--resume", root, *self.publish)
        self.assertEqual(0, resumed.returncode, resumed.stderr)
        plain, rules = self.snapshot().rows
        self.assertEqual(plain.observation.usd, rules.observation.usd)
        self.assertIsNotNone(rules.observation.usd)
        self.assertEqual(1, thaw_metrics(rules.observation.details)["attempts"])
        self.assertEqual(2, len(self.fixture.calls()))

    def _assert_reservation_recovers_without_retry(self, *, create_directory):
        self.stub.write_text(self.stub.read_text().replace('"input_tokens": 31',
                                                          '"input_tokens": 31, "cached_input_tokens": 7'))
        driver = """
import os
import sys
import infrastructure.matrix_checkpoint as matrix_checkpoint
from interfaces.decision_matrix import main
real_grant = matrix_checkpoint.grant_attempt
def interrupt_second(path, batch, slot):
    grant = real_grant(path, batch, slot)
    if slot == "002":
        if os.environ["CREATE_DIRECTORY"] == "1":
            (path / slot).mkdir()
        raise KeyboardInterrupt
    return grant
matrix_checkpoint.grant_attempt = interrupt_second
sys.exit(main(sys.argv[1:]))
"""

        # When the second grant is reserved but dispatch is interrupted.
        env = {**self.fixture.env, "PYTHONPATH": "tests/evals_runner/src", "CREATE_DIRECTORY": str(int(create_directory))}
        interrupted = subprocess.run([sys.executable, "-B", "-c", driver, "--live", *ARCHITECTURE, *self.publish],
                                     cwd=self.fixture.repo, env=env, text=True, capture_output=True, timeout=30)

        # Then the completed control is published and the reservation has no unknown usage.
        self.assertIn("Interrupted", interrupted.stderr)
        self.assertEqual(2, interrupted.returncode)
        root = self.fixture.batch(interrupted)
        self.assertEqual(create_directory, (root / "001/002").is_dir())
        original = self.snapshot()
        self.assertEqual(1, len(original.rows))
        self.assertEqual((), original.partials)
        self.assertEqual(1, len(self.fixture.calls()))
        replay = self.fixture.invoke("--collect", root, *self.publish)
        self.assertEqual(0, replay.returncode, replay.stderr)
        self.assertEqual(original, self.snapshot())

        # When resuming without retry permission, only the previously unstarted slot runs.
        continued = self.fixture.invoke("--live", "--resume", root, *self.publish)
        self.assertEqual(0, continued.returncode, continued.stderr)
        self.assertEqual(2, len(self.fixture.calls()))
        self.assertFalse(list((root / "001").glob("interrupted-*")))
        plain, rules = self.snapshot().rows
        self.assertEqual(original.rows[0], plain)
        self.assertEqual(1, thaw_metrics(rules.observation.details)["attempts"])
        self.assertIsNotNone(rules.observation.usd)
        self.assertEqual(plain.observation.usd, rules.observation.usd)

    def test_interrupt_after_grant_before_creating_directory_is_safe_to_resume(self):
        self._assert_reservation_recovers_without_retry(create_directory=False)

    def test_interrupt_after_creating_directory_before_launch_is_safe_to_resume(self):
        self._assert_reservation_recovers_without_retry(create_directory=True)

    def test_started_attempt_with_no_receipt_remains_visible_without_counting_a_confirmed_retry(self):
        # Given the client really runs but its returned receipt is lost before the checkpoint.
        self.stub.write_text(self.stub.read_text().replace('"input_tokens": 31',
                                                          '"input_tokens": 31, "cached_input_tokens": 7'))
        driver = """
import sys
import infrastructure.matrix_run as matrix_run
from interfaces.decision_matrix import main
real_invoke = matrix_run.invoke
def lose_receipt(*args, **kwargs):
    real_invoke(*args, **kwargs)
    raise OSError("Scripted receipt loss")
matrix_run.invoke = lose_receipt
sys.exit(main(sys.argv[1:]))
"""

        # When collecting partial evidence and recovering the stopped batch.
        run = subprocess.run([sys.executable, "-B", "-c", driver, "--live", *ARCHITECTURE, *self.publish],
                             cwd=self.fixture.repo, env={**self.fixture.env, "PYTHONPATH": "tests/evals_runner/src"},
                             text=True, capture_output=True, timeout=30)
        self.assertIn("Scripted receipt loss", run.stderr)
        root = self.fixture.batch(run)
        self.assertTrue((root / "001/001/trace.jsonl").is_file())
        partial, = self.snapshot().partials
        before_part, = thaw_metrics(partial.details)["segments"]
        self.assertFalse(before_part["usage_observed"])
        self.assertIsNone(partial.usd)

        # When its directory disappears but the grant survives in the cell checkpoint.
        directory = root / "001/001"
        parked = root / "parked-evidence"
        directory.rename(parked)
        report = self.latest.read_bytes()
        checkpoint_path = root / "001/batch.json"
        checkpoint = checkpoint_path.read_bytes()
        for flags in (("--collect", root), ("--live", "--resume", root),
                      ("--live", "--resume", root, "--retry-incomplete")):
            rejected = self.fixture.invoke(*flags, *self.publish)
            self.assertEqual(2, rejected.returncode, rejected.stderr)
            self.assertIn("Missing evidence directory for started attempt", rejected.stderr)
        self.assertEqual(checkpoint, checkpoint_path.read_bytes())
        self.assertEqual(report, self.latest.read_bytes())
        self.assertEqual(1, len(self.fixture.calls()))

        # When the evidence is restored and recovery is explicitly authorized.
        parked.rename(directory)
        resumed = self.fixture.invoke("--live", "--resume", root, "--retry-incomplete", *self.publish)
        self.assertEqual(0, resumed.returncode, resumed.stderr)

        # Then the original unknown segment survives once, and only the verified control carries a price.
        snapshot = self.snapshot()
        self.assertEqual((), snapshot.partials)
        plain, rules = snapshot.rows
        facts = thaw_metrics(plain.observation.details)
        self.assertIn(before_part, facts["segments"])
        self.assertEqual(2, facts["expected_segments"])
        self.assertEqual(1, facts["attempts"])
        self.assertIsNone(plain.observation.usd)
        self.assertIsNotNone(rules.observation.usd)
        self.assertEqual(3, len(self.fixture.calls()))

    def test_interrupt_during_receipt_write_preserves_returned_grade_and_usage(self):
        # Given the first receipt save is interrupted after the participant returns.
        driver = """
import sys
import infrastructure.matrix_checkpoint as matrix_checkpoint
from interfaces.decision_matrix import main
real_save = matrix_checkpoint.save
def interrupt_once(path, record):
    if path.name == "batch.json" and any(record["records"]):
        matrix_checkpoint.save = real_save
        raise KeyboardInterrupt
    real_save(path, record)
matrix_checkpoint.save = interrupt_once
sys.exit(main(sys.argv[1:]))
"""

        # When the coordinator handles the interrupt via the real CLI.
        run = subprocess.run([sys.executable, "-B", "-c", driver, "--live", *ARCHITECTURE, *self.publish],
                             cwd=self.fixture.repo, env={**self.fixture.env, "PYTHONPATH": "tests/evals_runner/src"},
                             text=True, capture_output=True, timeout=30)

        # Then it checkpoints and publishes the completed control with its measured usage.
        self.assertEqual(2, run.returncode, run.stderr)
        self.assertIn("Interrupted", run.stderr)
        row, = self.snapshot().rows
        self.assertEqual(38, thaw_metrics(row.observation.details)["tokens"])
        self.assertEqual(1, len(self.fixture.calls()))

    def test_rate_effective_dates_and_card_as_of_allow_cross_team_comparison(self):
        # Given two priced models from the bundled card with different effective dates.
        self.stub.write_text(self.stub.read_text().replace('"input_tokens": 31',
                                                          '"input_tokens": 31, "cached_input_tokens": 7'))

        # When the same cases are measured under both settings.
        run = self.fixture.invoke("--live", *ARCHITECTURE, "--tier", "frontier", *self.publish)
        self.assertEqual(0, run.returncode, run.stderr)

        # Then the card date holds comparison fixed while the original model dates remain visible.
        plain = [row for row in self.snapshot().rows if row.observation.condition == "plain"]
        standard, frontier = plain
        for row, effective in zip(plain, ("2026-11-29", "2026-12-13"), strict=True):
            metrics = thaw_metrics(row.observation.details)
            self.assertEqual("2026-12-13", metrics["price_date"])
            self.assertEqual(effective, metrics["rates"][0]["price_date"])
        self.assertEqual(standard.observation.uid, frontier.previous_team.uid)
        self.assertEqual(frontier.observation.usd - standard.observation.usd, frontier.previous_team.usd)

    def test_preflight_rejects_an_unpublishable_assignment_before_client_invocation(self):
        # Given a resolver setting with a valid CLI form outside the publication metric schema.
        path = self.fixture.repo / "config/models.json"
        original = path.read_text()
        for setting in ("model", "effort"):
            with self.subTest(setting=setting):
                config = json.loads(original)
                if setting == "model":
                    config["providers"]["openai"]["standard"] = "ft:gpt-6.1-terra:fixture"
                else:
                    config["efforts"]["openai"]["codex"]["low"] = "vendor:level:low"
                path.write_text(json.dumps(config))

                # When the operator opts in to publication.
                run = self.fixture.invoke("--live", *ARCHITECTURE, *self.publish)

                # Then no client is dispatched and the error explains the public schema restriction.
                self.assertIn("cannot be represented", run.stderr)
                self.assertEqual([], self.fixture.calls())
                self.assertFalse((self.fixture.bin / "version-check").exists())
                self.assertFalse(self.latest.exists())

    def test_replay_rejects_a_fabricated_archive_without_touching_results(self):
        # Given a completed batch with no archived retry.
        completed = self.fixture.invoke("--live", *ARCHITECTURE, *self.publish)
        self.assertEqual(0, completed.returncode, completed.stderr)
        root = self.fixture.batch(completed)
        before = self.latest.read_bytes()

        # When a directory is added after the cell inventory was recorded.
        (root / "001/interrupted-001-fabricated").mkdir()
        replay = self.fixture.invoke("--collect", root, *self.publish)

        # Then the new unbound attempt has no impact on the published observation.
        self.assertEqual(2, replay.returncode, replay.stderr)
        self.assertIn("Retry archive inventory changed", replay.stderr)
        self.assertEqual(before, self.latest.read_bytes())

    def test_dirty_inputs_and_selected_preview_cannot_publish(self):
        # Given a selected matrix run from draft measured inputs.
        runner = self.fixture.repo / "tests/evals_runner/src/interfaces/research_report.py"
        runner.write_text(runner.read_text() + "\n# A draft input.\n")
        preview = self.fixture.invoke("--live", *ARCHITECTURE)
        self.assertEqual(0, preview.returncode, preview.stderr)
        root = self.fixture.batch(preview)

        # When explicitly opting into publication with the draft or its saved results.
        live = self.fixture.invoke("--live", *ARCHITECTURE, *self.publish)
        collected = self.fixture.invoke("--collect", root, *self.publish)

        # Then both are rejected before results can change or the draft gains any extra calls.
        self.assertIn("Commit the measured inputs", live.stderr)
        self.assertIn("committed measured inputs", collected.stderr)
        self.assertEqual(2, len(self.fixture.calls()))
        self.assertFalse(self.latest.exists())


if __name__ == "__main__":
    unittest.main()
