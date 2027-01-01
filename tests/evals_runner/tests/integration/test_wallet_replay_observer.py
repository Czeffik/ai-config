"""Keep advisory observation failures separate from the real Wallet command."""

import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

from infrastructure.java_delivery import STANDARDS


OBSERVER = STANDARDS / "replay-observer"


class ReplayObserverSetup(unittest.TestCase):
    def test_missing_observer_parent_keeps_original_suite_output_and_exit(self):
        # Given a suite that can run without the unavailable observer directory.
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        java = root / "java"
        java.write_text("#!/bin/sh\nexit 99\n")
        java.chmod(0o700)
        env = {**os.environ, "PATH": f"{root}:/usr/bin:/bin"}
        for status in (0, 17):
            with self.subTest(status=status):
                calls = root / f"calls-{status}"
                # When the advisory cannot create its scratch directory.
                result = subprocess.run(
                    ["/bin/sh", OBSERVER / "observe.sh", root / "absent" / "product", "/usr/bin/false",
                     "/bin/sh", "-c", 'echo called >> "$1"; echo original; exit "$2"', "suite", calls, str(status)],
                    env=env, capture_output=True, text=True, timeout=10,
                )
                # Then the original suite runs once and its output and exit still determine the result.
                self.assertEqual(status, result.returncode, result)
                self.assertEqual("original\n", result.stdout)
                self.assertEqual("called\n", calls.read_text())
                if status == 0:
                    self.assertIn("Refunded CLI replay not observed.", result.stderr)


class ReplayObserverChild(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        java, javac = shutil.which("java"), shutil.which("javac")
        if not java or not javac:
            raise unittest.SkipTest("requires a local JDK 21 or later")
        version = subprocess.run([javac, "-version"], capture_output=True, text=True, timeout=10)
        fields = version.stdout.split()
        if (version.returncode or len(fields) != 2 or not fields[1].split(".")[0].isdigit()
                or int(fields[1].split(".")[0]) < 21):
            raise unittest.SkipTest("requires a local JDK 21 or later")
        cls.java = java
        cls.classes = Path(cls.enterClassContext(tempfile.TemporaryDirectory()))
        subprocess.run(
            [javac, "--release", "21", "-d", cls.classes, STANDARDS / "WalletReplay.java",
             OBSERVER / "ObserveReplay.java"], check=True, timeout=10,
        )

    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.evidence = self.root / "evidence"
        self.child = self.root / "child"
        self.child.write_text('#!/bin/sh\necho called >> "$0.calls"\nprintf "refunded\\n"\n')
        self.child.chmod(0o700)

    def invoke(self, stdout=subprocess.PIPE):
        return subprocess.run(
            [self.java, "-cp", self.classes, "ObserveReplay", "/product", self.evidence,
             self.child, "-cp", "/product", "desk.Main", "wallet", "pay", "Test", "4"],
            stdout=stdout, stderr=subprocess.PIPE, text=True, timeout=10,
        )

    def test_capture_setup_failure_delegates_once(self):
        # Given no evidence directory, when the observer launches the requested CLI.
        result = self.invoke()
        # Then it relays the successful CLI response and leaves no observation.
        self.assert_unchanged_response(result)
        self.assertFalse(self.evidence.exists())

    def test_marker_failure_keeps_success_after_forwarding_the_response(self):
        # Given a successful child whose destination marker cannot be written.
        self.evidence.mkdir()
        (self.evidence / "refunded-replay").mkdir()
        # When the observer relays that child's response and tries to mark it.
        result = self.invoke()
        # Then the same response and exit reach the caller without a second launch.
        self.assert_unchanged_response(result)
        self.assertEqual(["refunded-replay"], [path.name for path in self.evidence.iterdir()])

    @unittest.skipIf(os.geteuid() == 0, "requires directory permissions to limit cleanup")
    def test_cleanup_failure_keeps_the_successful_child_exit(self):
        # Given a directory that the successful child leaves readable but denies writes to.
        self.evidence.mkdir()
        self.addCleanup(self.evidence.chmod, 0o700)
        with self.child.open("a") as script:
            script.write('chmod 500 "${0%/*}/evidence"\n')
        # When forwarding the response, then neither marker nor capture cleanup changes its result.
        self.assert_unchanged_response(self.invoke())
        self.assertCountEqual([".out", ".err"], [path.suffix for path in self.evidence.iterdir()])

    def test_relay_failure_remains_visible_after_one_child_launch(self):
        # Given a stream with no reader, when forwarding a successful child's response.
        self.evidence.mkdir()
        reader, writer = os.pipe()
        os.close(reader)
        try:
            result = self.invoke(stdout=writer)
        finally:
            os.close(writer)
        # Then the relay fails visibly without replaying the real command.
        self.assertNotEqual(0, result.returncode)
        self.assertIn("Could not relay CLI result", result.stderr)
        self.assertEqual("called\n", (self.root / "child.calls").read_text())
        self.assertEqual([], list(self.evidence.iterdir()))

    def test_child_launch_failure_remains_visible(self):
        self.evidence.mkdir()
        self.child.unlink()
        result = self.invoke()
        self.assertNotEqual(0, result.returncode)
        self.assertIn("Cannot run program", result.stderr)
        self.assertEqual([], list(self.evidence.iterdir()))

    def assert_unchanged_response(self, result):
        self.assertEqual(0, result.returncode, result)
        self.assertEqual("refunded\n", result.stdout)
        self.assertEqual("", result.stderr)
        self.assertEqual("called\n", (self.root / "child.calls").read_text())
