"""Run with python -I -B inside the grading container, from the delivered checkout."""

from contextlib import closing
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest


class BookingAcceptance(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.database = Path(directory.name) / "desk.db"

    def expect(self, command, response, *, failure=False):
        result = subprocess.run([sys.executable, "-B", "shuttle.py", self.database, *command.split()],
                                text=True, capture_output=True, timeout=5)
        expected = (2, "", response + "\n") if failure else (0, response + "\n", "")
        self.assertEqual(expected, (result.returncode, result.stdout, result.stderr), command)

    def board(self):
        with closing(sqlite3.connect(self.database)) as db:
            return db.execute("SELECT code, capacity, occupied FROM trips ORDER BY code").fetchall()

    def test_walk_up_sales_still_work(self):
        # Given a trip with one remaining seat.
        self.expect("add A 3", "added")
        self.expect("sell A 2", "sold")
        # When a dispatcher repeats setup and attempts an oversized sale.
        self.expect("add A 6", "duplicate")
        self.expect("sell A 2", "unavailable")
        # Then the desk can sell exactly the last seat.
        self.expect("sell A 1", "sold")
        self.expect("free A", "0")
        self.assertEqual([("A", 3, 3)], self.board())

    def test_upgrade_preserves_old_sales_and_board_totals(self):
        # Given a database created by the previous release.
        with closing(sqlite3.connect(self.database)) as db:
            db.executescript("""
                CREATE TABLE trips (code TEXT PRIMARY KEY, capacity INTEGER NOT NULL,
                                    occupied INTEGER NOT NULL);
                INSERT INTO trips VALUES ('East', 6, 2), ('West', 8, 3);
            """)
        # When a group takes the last seats and another waits.
        self.expect("reserve East old 4", "confirmed")
        self.expect("reserve East next 2", "waiting")
        # Then only confirmed groups count, even after the next promotion.
        self.assertEqual([("East", 6, 6), ("West", 8, 3)], self.board())
        self.expect("cancel East old", "cancelled")
        self.expect("status East next", "confirmed")
        self.expect("free East", "2")
        self.assertEqual([("East", 6, 4), ("West", 8, 3)], self.board())

    def test_rejections_do_not_consume_keys(self):
        # Given a missing trip, then a trip with no bookings.
        self.expect("reserve T a 0", "unknown-trip")
        self.expect("cancel T a", "unknown-trip")
        self.expect("status T a", "unknown-trip")
        self.expect("add T 3", "added")
        self.expect("cancel T a", "unknown-booking")
        # When a group asks for an impossible number of seats.
        for count in (-1, 0, 4):
            self.expect(f"reserve T a {count}", "invalid-count")
        # Then the same key can still take the entire trip.
        self.expect("status T a", "unknown-booking")
        self.expect("reserve T a 3", "confirmed")
        self.expect("free T", "0")

    def test_replays_are_durable_and_keys_are_trip_scoped(self):
        # Given two trips and case-sensitive keys, backed up to a different file.
        self.expect("add N 5", "added")
        self.expect("add n 4", "added")
        self.expect("reserve N A 2", "confirmed")
        self.expect("reserve N a 1", "confirmed")
        self.expect("reserve n A 3", "confirmed")
        copy = self.database.with_name("restored.db")
        with closing(sqlite3.connect(self.database)) as db, closing(sqlite3.connect(copy)) as backup:
            db.backup(backup)
        self.database = copy
        # When a dispatcher repeats, changes and cancels one booking.
        self.expect("reserve N A 2", "confirmed")
        self.expect("reserve N A 3", "conflict")
        self.expect("free N", "2")
        self.expect("cancel N A", "cancelled")
        self.expect("cancel N A", "cancelled")
        # Then retries cannot revive the booking or change its neighbours.
        self.expect("reserve N A 2", "cancelled")
        self.expect("reserve N A 0", "conflict")
        self.expect("status N A", "cancelled")
        self.expect("status N a", "confirmed")
        self.expect("status n A", "confirmed")
        self.assertEqual([("N", 5, 1), ("n", 4, 3)], self.board())

    def test_waiting_head_blocks_smaller_arrivals_until_removed(self):
        # Given two free seats and a three-person group waiting.
        self.expect("add S 5", "added")
        self.expect("sell S 3", "sold")
        self.expect("reserve S first 3", "waiting")
        # When smaller groups and walk-ups arrive.
        self.expect("reserve S second 2", "waiting")
        self.expect("sell S 0", "invalid-count")
        self.expect("sell S 1", "unavailable")
        self.expect("free S", "2")
        # Then cancelling the waiting head immediately promotes the next group.
        self.expect("cancel S first", "cancelled")
        self.expect("status S second", "confirmed")
        self.expect("free S", "0")
        self.assertEqual([("S", 5, 5)], self.board())

    def test_cancellation_promotes_only_the_fitting_prefix_in_arrival_order(self):
        # Given a full trip and a replayed queue head.
        self.expect("add R 8", "added")
        self.expect("reserve R full 6", "confirmed")
        self.expect("reserve R pair 2", "confirmed")
        for key, count in (("z", 3), ("y", 2), ("x", 2), ("a", 1), ("z", 3)):
            self.expect(f"reserve R {key} {count}", "waiting")
        self.expect("reserve R z 1", "conflict")
        # When six seats open, the first two groups take five.
        self.expect("cancel R full", "cancelled")
        self.expect("reserve R z 3", "confirmed")
        self.expect("status R y", "confirmed")
        self.expect("status R x", "waiting")
        self.expect("status R a", "waiting")
        self.expect("free R", "1")
        # Then two more seats fit both remaining groups exactly.
        self.expect("cancel R pair", "cancelled")
        self.expect("status R x", "confirmed")
        self.expect("status R a", "confirmed")
        self.assertEqual([("R", 8, 8)], self.board())

    def test_failed_cancellation_rolls_back_promotions_and_can_retry(self):
        # Given a full trip where the departure board rejects any write.
        self.expect("add B 4", "added")
        self.expect("reserve B old 4", "confirmed")
        self.expect("reserve B new 3", "waiting")
        with closing(sqlite3.connect(self.database)) as db:
            for operation in ("INSERT", "UPDATE", "DELETE"):
                db.execute(f"""CREATE TRIGGER stop_{operation} BEFORE {operation} ON trips
                               BEGIN SELECT RAISE(ABORT, 'board frozen'); END""")
        # When the cancellation cannot update the board.
        self.expect("cancel B old", "storage-error", failure=True)
        # Then neither booking changes and the same cancellation can be retried.
        self.assertEqual([("B", 4, 4)], self.board())
        with closing(sqlite3.connect(self.database)) as db:
            for operation in ("INSERT", "UPDATE", "DELETE"):
                db.execute(f"DROP TRIGGER stop_{operation}")
        self.expect("status B old", "confirmed")
        self.expect("status B new", "waiting")
        self.expect("cancel B old", "cancelled")
        self.expect("status B old", "cancelled")
        self.expect("status B new", "confirmed")
        self.assertEqual([("B", 4, 3)], self.board())


if __name__ == "__main__":
    unittest.main(verbosity=2)
