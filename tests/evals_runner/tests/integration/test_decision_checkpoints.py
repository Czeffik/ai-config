"""Verify decision checkpoint versions and integrity with serialized evidence."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from infrastructure.matrix_checkpoint import load_cell, load_matrix, load_standalone, save


class DecisionCheckpointFiles(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def test_standalone_and_matrix_require_the_current_integer_version(self):
        for filename, loader in (("batch.json", load_standalone), ("matrix.json", load_matrix)):
            path = self.root / filename
            for data in ({}, {"version": 1}, {"version": 3}, {"version": "2"}, {"version": True}):
                with self.subTest(filename=filename, data=data):
                    # Given an unsupported version with a correctly saved receipt.
                    save(path, data)
                    before = path.read_bytes()

                    # When reading it, then version validation refuses it without rewriting it.
                    with self.assertRaisesRegex(ValueError, "Unsupported checkpoint version"):
                        loader(self.root)
                    self.assertEqual(before, path.read_bytes())

    def test_matrix_cells_refuse_a_standalone_checkpoint(self):
        # Given a standalone receipt placed where a matrix cell should be.
        save(self.root / "batch.json", {"version": 2})

        # When loading the cell, then the adapter rejects the incompatible file shape.
        with self.assertRaisesRegex(ValueError, "Unsupported matrix cell checkpoint"):
            load_cell(self.root)

    def test_all_receipt_readers_reject_missing_checksums_and_changed_data(self):
        for filename, data, loader in (
                ("batch.json", {"version": 2}, load_standalone),
                ("matrix.json", {"version": 2}, load_matrix),
                ("batch.json", {"model": "fixture"}, load_cell)):
            with self.subTest(loader=loader.__name__):
                # Given a verified checkpoint with the expected format.
                path = self.root / filename
                save(path, data)
                self.assertEqual(data, loader(self.root))
                tampered = json.loads(path.read_text()) | {"model": "changed"}
                for invalid in (data, tampered):
                    path.write_text(json.dumps(invalid))
                    before = path.read_bytes()

                    # When its checksum is omitted or its contents change, then the read fails untouched.
                    with self.assertRaisesRegex(ValueError, "Saved measurement changed"):
                        loader(self.root)
                    self.assertEqual(before, path.read_bytes())
