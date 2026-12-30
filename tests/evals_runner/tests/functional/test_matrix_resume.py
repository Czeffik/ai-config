"""Exercise matrix recovery only with isolated local CLI fixtures."""

import fcntl
import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from infrastructure.matrix_checkpoint import load, save
from functional.test_decision_matrix import MatrixFixture


ONE = ("--suite", "rules", "--case", "architecture", "--tier", "standard", "--effort", "low")


class MatrixRecovery(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.fixture = MatrixFixture(Path(directory.name).resolve())
        self.fixture.latest.write_text("Existing baseline\n")

    def fail_second(self, *options):
        stub = self.fixture.bin / "codex"
        stub.write_text(stub.read_text().replace('if (directory / "fail").exists():',
                        'if (directory / "fail").exists() and Path.cwd().parent.name == "002":'))
        marker = self.fixture.bin / "fail"
        marker.touch()
        run = self.fixture.invoke("--live", *options)
        marker.unlink()
        self.assertNotEqual(0, run.returncode)
        self.assertIn("errors 1", run.stdout, run.stderr)
        self.assertEqual(2, len(self.fixture.calls()))
        return self.fixture.batch(run)

    def test_completed_results_are_reused_and_failed_work_needs_explicit_retry(self):
        # Given one verified answer and a client error.
        root = self.fail_second(*ONE)
        original = (root / "001/001/trace.jsonl").read_bytes()
        failed = (root / "001/002/trace.jsonl").read_bytes()
        manifest = (root / "matrix.json").read_bytes()
        (self.fixture.bin / "version-check").unlink()
        # When previewing or asking to continue without retry permission.
        plan = self.fixture.invoke("--plan", "--resume", root, "--jobs", "4")
        self.assertEqual(0, plan.returncode, plan.stderr)
        self.assertIn("Verified 1/2", plan.stdout)
        self.assertIn("001/002", plan.stdout)
        self.assertIn("may duplicate usage", plan.stdout)
        self.assertFalse((self.fixture.bin / "version-check").exists())
        for options in (("--live",), ("--live", "--tier", "advanced"), ("--live", "--mode", "full"),
                        ("--plan", "--retry-incomplete"), ("--collect", root), ()):
            result = self.fixture.invoke(*options, "--resume", root)
            self.assertNotEqual(0, result.returncode)
        self.assertEqual(manifest, (root / "matrix.json").read_bytes())
        self.assertEqual(2, len(self.fixture.calls()))
        # Then deliberate retry preserves both pieces of evidence and completes the report once.
        run = self.fixture.invoke("--live", "--resume", root, "--jobs", "2", "--retry-incomplete")
        self.assertEqual(0, run.returncode, run.stderr)
        self.assertIn("Progress 2/2", run.stdout)
        self.assertIn("ETA 0:00:00", run.stdout)
        self.assertIn("2 unpriced", run.stdout)
        self.assertIn("priced subtotal", run.stdout)
        self.assertEqual(original, (root / "001/001/trace.jsonl").read_bytes())
        archive, = (root / "001").glob("interrupted-002-*")
        self.assertEqual(failed, (archive / "trace.jsonl").read_bytes())
        self.assertEqual(23, json.loads((archive / "interrupted.json").read_text())["exit_code"])
        summary = (root / "summary.md").read_text()
        self.assertIn("wall time", summary)
        self.assertIn("summed participant time", summary)
        self.assertIn("1 archived", summary)
        self.assertEqual(summary, self.fixture.invoke("--collect", root).stdout)
        self.assertNotEqual(0, self.fixture.invoke("--live", "--resume", root).returncode)
        self.assertEqual(3, len(self.fixture.calls()))
        self.assertEqual("Existing baseline\n", self.fixture.latest.read_text())

    def test_recovery_rejects_another_writer_changed_inputs_client_and_corrupt_evidence(self):
        # Given a recoverable preview and permission to replace a failed call.
        root = self.fail_second(*ONE)
        options = ("--live", "--resume", root, "--retry-incomplete")
        # When the batch is locked, inputs or the client drift, or evidence changes.
        with (root / ".matrix.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            self.assertIn("Another process", self.fixture.invoke(*options).stderr)
        for path, addition, error in (
                (self.fixture.repo / "rules/collaboration.md", "change", "inputs changed"),
                (self.fixture.bin / "codex", "", "client version changed"),
                (root / "001/001/answer.txt", "change", "trace or answer changed"),
                (root / "001/batch.json", "", "Saved measurement changed"),
                (root / "matrix.json", "", "Saved measurement changed")):
            with self.subTest(path=path):
                original = path.read_text()
                if path.name == "codex":
                    changed = original.replace("codex-cli fixture", "different client")
                elif path.suffix == ".json":
                    changed = json.dumps({**json.loads(original), "extra": True})
                else:
                    changed = original + addition
                path.write_text(changed)
                run = self.fixture.invoke(*options)
                path.write_text(original)
                # Then no new participant runs or replaces previous evidence.
                self.assertNotEqual(0, run.returncode)
                self.assertIn(error, run.stderr)
                self.assertEqual(2, len(self.fixture.calls()))
                self.assertFalse((root / "summary.md").exists())
                self.assertFalse(list((root / "001").glob("interrupted-*")))

    def test_filtered_resume_requires_the_same_draft_runner_inputs(self):
        # Given a filtered preview started with a draft measured input.
        runner = self.fixture.repo / "tests/evals_runner/src/infrastructure/decision_collection.py"
        draft = runner.read_text() + "\n# Draft runner input.\n"
        runner.write_text(draft)
        root = self.fail_second(*ONE)
        state = (root / "matrix.json").read_bytes()
        original = json.loads(state)["context"]["source_revision"]
        (self.fixture.bin / "version-check").unlink()
        options = ("--plan", "--resume", root)

        # When inspecting the preview with the original draft and a changed report.
        self.fixture.latest.write_text("Generated report update.\n")
        valid = self.fixture.invoke(*options)

        # Then it can reuse the saved result.
        self.assertEqual(0, valid.returncode, valid.stderr)
        self.assertIn("Verified 1/2", valid.stdout)

        # When that draft runner input changes again.
        runner.write_text(draft + "# Different draft.\n")
        changed = self.fixture.invoke(*options)

        # Then it identifies how to recover and leaves the saved checkpoint intact.
        self.assertNotEqual(0, changed.returncode)
        self.assertIn("Measured inputs changed", changed.stderr)
        self.assertIn(original, changed.stderr)
        self.assertIn("Restore any original draft inputs", changed.stderr)
        self.assertEqual(state, (root / "matrix.json").read_bytes())
        self.assertFalse((self.fixture.bin / "version-check").exists())
        self.assertEqual(2, len(self.fixture.calls()))

    def test_committed_runner_change_requires_the_original_revision(self):
        # Given an interrupted full matrix and a committed change to the grading runner.
        root = self.fail_second("--tier", "lightweight", "--effort", "low")
        state = (root / "matrix.json").read_bytes()
        original = json.loads(state)["context"]["revision"]
        runner = self.fixture.repo / "tests/evals_runner/src/infrastructure/decision_collection.py"
        with runner.open("a") as source:
            source.write("\n# Changed runner input.\n")
        subprocess.run(["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                        "commit", "-qam", "Change a measured runner file"],
                       cwd=self.fixture.repo, env=self.fixture.env, check=True, timeout=10)
        (self.fixture.bin / "version-check").unlink()

        # When inspecting or attempting to continue.
        for mode, flags in (("--plan", ()), ("--live", ("--retry-incomplete",))):
            with self.subTest(mode=mode):
                result = self.fixture.invoke(mode, "--resume", root, *flags)

                # Then both paths direct the operator to the original revision.
                self.assertNotEqual(0, result.returncode)
                self.assertIn("Measured inputs changed", result.stderr)
                self.assertIn(original, result.stderr)
                self.assertEqual(state, (root / "matrix.json").read_bytes())
                self.assertFalse((self.fixture.bin / "version-check").exists())
                self.assertEqual(2, len(self.fixture.calls()))

    def test_unsupported_and_corrupt_checkpoints_never_create_writer_artifacts(self):
        # Given a publishable partial grid and no existing writer lock.
        published = self.fixture.base / "reports"
        root = self.fail_second(*ONE, "--publish", "--publish-dir", published)
        (root / ".matrix.lock").unlink()
        (self.fixture.bin / "version-check").unlink()
        manifest, cell = root / "matrix.json", root / "001/batch.json"
        original = load(manifest)
        for path, contents, checksummed, error in (
                (manifest, {**original, "version": 1}, False, "Unsupported checkpoint version"),
                (manifest, {**original, "version": 1}, True, "Unsupported checkpoint version"),
                (manifest, {**original, "version": 3}, True, "Unsupported checkpoint version"),
                (manifest, original, False, "Saved measurement changed"),
                (cell, {**load(cell), "version": 1}, True, "Unsupported matrix cell checkpoint"),
                (cell, load(cell), False, "Saved measurement changed")):
            with self.subTest(path=path, version=contents.get("version"), checksummed=checksummed):
                saved = path.read_bytes()
                if checksummed:
                    save(path, contents)
                else:
                    path.write_text(json.dumps(contents))
                before = self.snapshot(root, published)

                # When inspecting, continuing or publishing that checkpoint.
                for options in (("--plan", "--resume", root),
                                ("--live", "--resume", root, "--retry-incomplete"),
                                ("--collect", root, "--publish", "--publish-dir", published)):
                    with self.subTest(options=options):
                        result = self.fixture.invoke(*options)

                        # Then the run, its published evidence and their directory contents are untouched.
                        self.assertEqual(2, result.returncode, result.stderr)
                        self.assertIn(error, result.stderr)
                        self.assertEqual(before, self.snapshot(root, published))
                        self.assertFalse((root / ".matrix.lock").exists())
                        self.assertFalse((self.fixture.bin / "version-check").exists())
                        self.assertEqual(2, len(self.fixture.calls()))
                path.write_bytes(saved)

    def test_writers_revalidate_existing_evidence_after_acquiring_the_lock(self):
        # Given a valid check before locking and a concurrent change during lock acquisition.
        published = self.fixture.base / "reports"
        root = self.fail_second(*ONE, "--publish", "--publish-dir", published)
        cell = root / "001/batch.json"
        original = cell.read_bytes()
        (self.fixture.bin / "version-check").unlink()
        driver = """
from contextlib import contextmanager
import sys
sys.path.insert(0, 'tests/evals_runner/src')
import infrastructure.matrix_checkpoint as checkpoint
from interfaces.decision_matrix import main

writer = checkpoint.writer

@contextmanager
def with_concurrent_change(root):
    with writer(root):
        cell = root / '001/batch.json'
        cell.write_bytes(cell.read_bytes().replace(b'"protocol"', b'"changed"'))
        yield

checkpoint.writer = with_concurrent_change
raise SystemExit(main(sys.argv[1:]))
"""
        for options in (("--live", "--resume", root, "--retry-incomplete"),
                        ("--collect", root, "--publish", "--publish-dir", published)):
            with self.subTest(options=options):
                before = self.snapshot(root, published)

                # When executing a writer command with the concurrent change.
                result = subprocess.run([sys.executable, "-B", "-c", driver, *options],
                                        cwd=self.fixture.repo, env=self.fixture.env,
                                        text=True, capture_output=True, timeout=30)

                # Then it sees the new state and leaves all other evidence untouched.
                self.assertEqual(2, result.returncode, result.stderr)
                self.assertIn("Saved measurement changed", result.stderr)
                self.assertEqual(original.replace(b'"protocol"', b'"changed"'), cell.read_bytes())
                before[cell] = cell.read_bytes()
                self.assertEqual(before, self.snapshot(root, published))
                self.assertFalse((self.fixture.bin / "version-check").exists())
                self.assertEqual(2, len(self.fixture.calls()))
                cell.write_bytes(original)

    @staticmethod
    def snapshot(*directories):
        files = {}
        for root in directories:
            for path in root.rglob("*"):
                if path.is_symlink():
                    files[path] = path.readlink()
                else:
                    files[path] = path.read_bytes() if path.is_file() else None
        return files

    def test_clean_stop_between_calls_needs_no_retry_and_counts_priced_usage(self):
        # Given a matrix stopped between calls with one verified result and an unused slot.
        stub = self.fixture.bin / "codex"
        stub.write_text(stub.read_text().replace('"input_tokens": 31', '"input_tokens": 31, "cached_input_tokens": 7'))
        root = self.fail_second(*ONE)
        path = root / "001/batch.json"
        batch = load(path)
        batch["records"][1] = None
        save(path, batch)
        shutil.rmtree(root / "001/002")
        # When explicitly resuming from the next unused slot.
        run = self.fixture.invoke("--live", "--resume", root)
        # Then both results are counted once at the saved rate.
        self.assertEqual(0, run.returncode, run.stderr)
        self.assertIn("Verified 1/2", run.stdout)
        self.assertIn("0 unpriced", run.stdout)
        self.assertIn("estimated USD 0.000119", run.stdout)
        self.assertEqual(3, len(self.fixture.calls()))

    def test_missing_started_cell_cannot_silently_repeat_previous_calls(self):
        # Given a started cell whose evidence is no longer available.
        root = self.fail_second(*ONE)
        (root / "001").rename(root / "lost")
        # When even explicit retry permission is given.
        run = self.fixture.invoke("--live", "--resume", root, "--retry-incomplete")
        # Then the operator must first recover the checkpoint.
        self.assertNotEqual(0, run.returncode)
        self.assertIn("Missing checkpoint", run.stderr)
        self.assertEqual(2, len(self.fixture.calls()))

    def test_resume_reuses_a_complete_cell_and_verifies_the_remaining_settings(self):
        # Given a completed first setting followed by a failed call in the next.
        stub = self.fixture.bin / "codex"
        stub.write_text(stub.read_text().replace('if (directory / "fail").exists():',
                        'if (directory / "fail").exists() and Path.cwd().parents[1].name == "002":'))
        marker = self.fixture.bin / "fail"
        marker.touch()
        run = self.fixture.invoke("--live", "--mode", "quick", "--suite", "rules", "--case", "architecture")
        root = self.fixture.batch(run)
        self.assertNotEqual(0, run.returncode)
        self.assertEqual(3, len(self.fixture.calls()))
        marker.unlink()
        saved = (root / "001/batch.json").read_bytes()
        # When continuing the saved mode with permission to repeat the failed call.
        run = self.fixture.invoke("--live", "--resume", root, "--retry-incomplete")
        # Then only the remaining two calls run and offline replay matches the report.
        self.assertEqual(0, run.returncode, run.stderr)
        self.assertIn("Verified 2/4", run.stdout)
        self.assertIn("Progress 4/4", run.stdout)
        self.assertEqual(5, len(self.fixture.calls()))
        self.assertEqual(saved, (root / "001/batch.json").read_bytes())
        self.assertEqual((root / "summary.md").read_text(), self.fixture.invoke("--collect", root).stdout)
