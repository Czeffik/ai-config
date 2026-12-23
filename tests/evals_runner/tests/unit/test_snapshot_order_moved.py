from pathlib import Path
import unittest

from domain.snapshot_order import snapshot_order


class SnapshotOrderTest(unittest.TestCase):
    def test_latest_report_orders_snapshots_written_in_the_same_second(self):
        # Given archived snapshots from before and after subsecond precision was introduced.
        base = Path("/suite/results")
        names = ["2026-11-29T100000Z-999999-first", "2026-11-29T100001Z-aaaa",
                 "2026-11-29T100001Z-100001-zzzz", "2026-11-29T100001Z-100002-aaaa"]
        paths = [base / name / "details.json" for name in names]
        # When locating the latest snapshot, then chronology wins over a random directory suffix.
        self.assertEqual(paths, sorted(reversed(paths), key=snapshot_order))
