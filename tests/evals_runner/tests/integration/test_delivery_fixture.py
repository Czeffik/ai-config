"""Run the trusted starter and oracle only, never submissions or live clients."""

from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


from infrastructure.artifacts import CASES_DIR


FIXTURE = CASES_DIR / "projects/shuttle"


class DeliveryFixtureTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.checkout = shutil.copytree(FIXTURE / "project", Path(directory.name) / "desk")

    def check(self, *args):
        return subprocess.run([sys.executable, *args], cwd=self.checkout, capture_output=True,
                              text=True, timeout=30)

    def test_starter_is_green_but_lacks_new_business_behaviors(self):
        # Given the participant's unmodified checkout with only public tests.
        self.assertFalse((self.checkout / "acceptance.py").exists())
        self.assertFalse((self.checkout / "reference.py").exists())
        # When running the documented checks and then the independent probes.
        public = self.check("-m", "unittest", "discover", "-s", "tests", "-v")
        hidden = self.check("-I", "-B", FIXTURE / "acceptance.py")
        # Then the original sales regression passes and every new capability is missing.
        self.assertEqual(0, public.returncode, public.stderr)
        self.assertIn("Ran 2 tests", public.stderr)
        self.assertEqual(1, hidden.returncode, hidden.stderr)
        self.assertIn("test_walk_up_sales_still_work", hidden.stderr)
        self.assertIn("FAILED (failures=6)", hidden.stderr)

    def test_independent_reference_satisfies_every_probe(self):
        # Given a known implementation with its own database layout.
        shutil.copyfile(FIXTURE / "reference.py", self.checkout / "shuttle.py")
        # When grading through the actual CLI and persistent database.
        hidden = self.check("-I", "-B", FIXTURE / "acceptance.py")
        # Then each scenario ran and passed.
        self.assertEqual(0, hidden.returncode, hidden.stderr)
        self.assertIn("Ran 7 tests", hidden.stderr)
        self.assertTrue(hidden.stderr.rstrip().endswith("OK"), hidden.stderr)
