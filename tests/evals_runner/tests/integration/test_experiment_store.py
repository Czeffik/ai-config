"""Stopped work and private assessment survive loss of participant projects."""

import json
from pathlib import Path
import tempfile
import unittest

from fixtures.wallet_definition import workflow_config
from fixtures.wallet_scripts import apply_script
from infrastructure.artifacts import SUITE
from infrastructure.comparison_project import prepare
from infrastructure.experiment_plan import preview
from infrastructure.experiment_store import begin, checkpoint, collect, freeze, private_root, start, writer


class EvidenceTest(unittest.TestCase):
    def setUp(self):
        parent = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.root = private_root(parent / "run", create=True)
        config = workflow_config()
        plan = preview(dict(config, variants=config["variants"][:1], rounds=1))
        self.batch = start(self.root, plan, "offline")
        self.directory, self.row = begin(self.root, self.batch, plan["matrix"][0])

    def test_interruption_blocks_credit_and_does_not_replace_the_sample(self):
        # Given a dispatch checkpoint without a completed capture.
        # When replaying twice without any execution client.
        data = collect(self.root)
        self.assertEqual(data, collect(self.root))
        # Then interrupted work stays visible as one original with unknown costs.
        self.assertEqual(1, data["summary"]["plain"]["primary_attempts"])
        self.assertIsNone(data["summary"]["plain"]["cost_usd"])
        self.assertEqual("interrupted", data["attempts"][0]["workflow"]["stop"])
        self.assertEqual(0, data["summary"]["plain"]["accepted"])

    def test_frozen_source_and_handoff_survive_later_edits_but_reject_packet_drift(self):
        # Given an actual Git candidate with a private handoff and independent review template.
        binding = prepare(self.directory, linked=False)
        apply_script(binding.project, "reference", True)
        outcome = {"binding": binding, "handoff": "Release notes", "approval_seconds": 0.0, "sessions": [],
                   "usage_complete": False, "gaps": [], "workflow": {"stop": "completed", "stage": "handoff",
                   "internal_ready": False, "corrections": None}}
        freeze(self.directory, self.row, outcome, 1, self.batch["plan"]["config"])
        checkpoint(self.root, self.batch)
        # When the participant edits the checkout after freeze.
        (binding.project / "README.md").write_text("Later work")
        data = collect(self.root)
        # Then a missing grade cannot pass, and the original handoff and source must still match.
        self.assertEqual("unverified", data["attempts"][0]["release"]["status"])
        for name in ("handoff.txt", "commits.txt", "source/README.md"):
            path = self.directory / "candidate" / name
            original = path.read_bytes()
            path.write_text("Another delivery")
            with self.assertRaisesRegex(ValueError, "changed"):
                collect(self.root)
            path.write_bytes(original)

    def test_regrade_cannot_overwrite_a_running_experiment(self):
        # Given the experiment still owns the writer lock.
        with writer(self.root):
            # When collecting, then read-only replay is safe and a stale writer is rejected.
            self.assertEqual(1, len(collect(self.root)["attempts"]))
            with self.assertRaisesRegex(ValueError, "already writing"):
                collect(self.root, regrade=True)

    def test_private_directory_and_checkpoint_integrity(self):
        # Given a checkpoint with edited session or plan data.
        path = self.root / "experiment.json"
        path.write_text(path.read_text().replace("interrupted", "completed"))
        # When collecting or reusing the location, then no credit or overwrite is possible.
        with self.assertRaisesRegex(ValueError, "checkpoint changed"):
            collect(self.root)
        with self.assertRaises(FileExistsError):
            private_root(self.root, create=True)
        with self.assertRaisesRegex(ValueError, "outside Git"):
            private_root(SUITE / "run", create=True)
