"""Qualify the trusted Wallet checks with real, anonymous snapshots and no model."""

import os
from pathlib import Path
import tempfile
import unittest

from fixtures.wallet_replay import CHECK_IMAGE
from infrastructure import java_delivery as java
from infrastructure.comparison_project import capture, prepare
from infrastructure.wallet_comparison import apply_script, grader_inputs
from infrastructure.wallet_grader import WalletGrader


@unittest.skipUnless(os.environ.get("AI_WALLET_DOCKER") == "1", "requires local Wallet image and JARs")
class WalletControls(unittest.TestCase):
    def test_starter_reference_and_broken_controls(self):
        # Given the pinned image and verified external tools.
        # When qualifying the grader, then every positive and negative control must match.
        self.assertEqual(0, java.check_image(CHECK_IMAGE))

    def test_committed_dirty_and_linked_copies_are_graded_only_by_snapshot(self):
        # Given equivalent deliverables and two single-defect controls.
        root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        grader = WalletGrader(CHECK_IMAGE, grader_inputs())
        products = []
        for n, scenario in enumerate(("reference", "reference", "dirty", "known-bad", "weak-tests")):
            directory = root / str(n)
            directory.mkdir()
            binding = prepare(directory, linked=n == 0)
            apply_script(binding.project, scenario, committed=scenario != "dirty")
            # When the grader receives only the frozen source, in linked-first order.
            snapshot = directory / "source"
            evidence = capture(binding, snapshot)
            self.assertEqual("delivered", evidence["state"])
            self.assertEqual(scenario != "dirty", evidence["clean"])
            products.append(grader.grade(snapshot, evidence["snapshot_sha256"]))
        # Then labels, branch layout and clean state confer no product credit.
        reference, primary, dirty, broken, weak = products
        self.assertEqual(3, len(grader.grades))
        self.assertEqual(reference, primary)
        self.assertEqual(reference, dirty)
        self.assertEqual("pass", reference["status"])
        self.assertEqual("pass", reference["regression"]["status"])
        self.assertEqual("reported", reference["checks"]["submitted"]["status"])
        self.assertEqual(8, broken["checks"]["hidden"]["passed"])
        self.assertEqual("fail", broken["checks"]["hidden"]["scenarios"]["refund_once"])
        self.assertEqual("fail", broken["behavior"])
        self.assertEqual("unverified", broken["regression"]["status"])
        self.assertEqual("fail", broken["checks"]["submitted"]["status"])
        self.assertEqual("pass", weak["behavior"])
        self.assertEqual("fail", weak["regression"]["status"])
