"""Integrity checks before an anonymous Wallet source or regression control can run."""

from pathlib import Path
import tempfile
import unittest

from infrastructure import java_delivery as java
from infrastructure.artifacts import copy_fixture
from infrastructure.delivery_project import tree_hash
from infrastructure.wallet_grader import WalletGrader, regression


class FrozenGraderInputs(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.source = copy_fixture(java.STARTER, self.root / "source", java.STARTER_FILES)

    def test_digest_is_rechecked_before_an_identical_grade_can_be_reused(self):
        # Given an anonymous snapshot whose bytes changed after capture.
        fingerprint = tree_hash(self.source)
        (self.source / "README.md").write_text("different bytes")
        grader = WalletGrader("unused", {})
        # When presenting the previous identity, then even a previously graded digest is rejected.
        grader.grades[fingerprint] = {"status": "pass"}
        with self.assertRaisesRegex(ValueError, "snapshot changed"):
            grader.grade(self.source, fingerprint)

    def test_changed_reference_is_rejected_before_baseline_or_mutant_execution(self):
        # Given candidate tests and a different frozen control fingerprint.
        inputs = {"expected_starter": tree_hash(self.source), "reference_sha256": "0" * 64}
        copy_fixture(java.FIXTURE / "reference", self.source, java.REFERENCE_FILES, overlay=True)
        # When staging the control, then fail before executing either suite.
        with self.assertRaisesRegex(ValueError, "reference changed"):
            regression(self.source, "unused", self.root, {}, inputs)
