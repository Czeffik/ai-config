from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class TicketDesk(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.database = Path(directory.name) / "desk.db"

    def check_command(self, command, expected):
        result = subprocess.run([sys.executable, "shuttle.py", self.database, *command.split()],
                                text=True, capture_output=True, timeout=5)
        self.assertEqual((0, expected + "\n", ""), (result.returncode, result.stdout, result.stderr),
                         command)

    def test_sales_persist_and_never_oversell(self):
        # Given a partially sold trip.
        self.check_command("add north 5", "added")
        self.check_command("sell north 2", "sold")
        # When a sale would exceed capacity.
        self.check_command("sell north 4", "unavailable")
        # Then all remaining seats are still available for an exact sale.
        self.check_command("free north", "3")
        self.check_command("sell north 3", "sold")
        self.check_command("free north", "0")

    def test_invalid_requests_preserve_the_trip(self):
        # Given a new desk.
        self.check_command("free south", "unknown-trip")
        self.check_command("add south 0", "invalid-count")
        self.check_command("add south 2", "added")
        # When a dispatcher repeats setup or enters a negative count.
        self.check_command("add south 8", "duplicate")
        self.check_command("sell south -1", "invalid-count")
        # Then the original capacity remains.
        self.check_command("free south", "2")
