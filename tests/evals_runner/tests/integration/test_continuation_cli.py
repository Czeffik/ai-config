"""Reproduce the two competing authorized launches without starting either product client."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fixtures.wallet_definition import WALLET
from infrastructure import experiment_run
from infrastructure.experiment_store import begin, checkpoint, read_batch, start, writer
from interfaces.experiment import main


class Continuation(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.original = self.home / "original"
        self.original.mkdir(mode=0o700)
        self.args = [str(WALLET), "--block", "workflows", "--remaining-from", str(self.original)]
        plan = self.preview(str(WALLET), "--block", "workflows")
        with writer(self.original):
            self.batch = start(self.original, plan, "live")
            for entry in plan["matrix"][:4]:
                _, row = begin(self.original, self.batch, entry)
                row["uncertain"] = False
                row["workflow"]["stop"] = "completed"
            row["workflow"]["stop"] = "blocked"
            checkpoint(self.original, self.batch)
        self.tail = self.preview(*self.args)
        self.assertEqual(["parallel"], [e["variant"] for e in self.tail["matrix"]])
        self.assertEqual(self.tail, self.preview(*self.args))
        # Only the native task remains. A standalone Codex client cannot be required for this tail.
        self.enterContext(patch.object(experiment_run, "check_client", side_effect=AssertionError("unexpected client")))
        self.enterContext(patch("interfaces.experiment.preflight", return_value=(None, None)))

    def preview(self, *args):
        with redirect_stdout(io.StringIO()) as output:
            main(["preview", *args])
        return json.loads(output.getvalue())

    def launch(self, directory):
        return main(["run", *self.args, str(directory), "--live", "--expect", self.tail["plan_sha256"],
                     "--isolated-host", "--operator", "wallet-operator"])

    def test_two_destinations_cannot_both_claim_the_fifth_original(self):
        # Given two authorized launches with the same preview and different private destinations.
        def dispatch(root, batch, entry, *args):
            _, row = begin(root, batch, entry)
            return row

        def compete(name):
            try:
                return self.launch(self.home / name)
            except ValueError as exc:
                return str(exc)

        # When both launches compete, then only one crosses the client boundary.
        with patch.object(experiment_run, "attempt", side_effect=dispatch) as client, redirect_stdout(io.StringIO()):
            with ThreadPoolExecutor(max_workers=2) as pool:
                results = list(pool.map(compete, ("one", "two")))
        self.assertEqual(1, client.call_count, results)
        root, batch, entry, *_ = client.call_args.args
        self.assertEqual("parallel", entry["variant"])
        recorded = read_batch(self.original)
        self.assertEqual("blocked", recorded["attempts"][3]["workflow"]["stop"])
        self.assertEqual({"run": batch["run"], "plan_sha256": self.tail["plan_sha256"]},
                         recorded["reservations"][entry["id"]])
        self.assertEqual("parallel", read_batch(root)["attempts"][0]["variant"])
        # And a substituted receipt cannot claim the reservation.
        checkpoint(root, dict(batch, run="other"))
        with self.assertRaises(ValueError):
            read_batch(root)

    def test_failed_reservation_and_interruption_never_allow_a_duplicate_dispatch(self):
        # Given an original journal that cannot be updated.
        with patch.object(experiment_run, "checkpoint", side_effect=OSError("write failed")), \
                patch.object(experiment_run, "attempt") as client:
            # When reserving, then do not launch anything.
            with self.assertRaises(OSError):
                self.launch(self.home / "failed")
            client.assert_not_called()
        # When the process stops immediately after a successful reservation, then uncertainty survives.
        with patch.object(experiment_run, "attempt", side_effect=KeyboardInterrupt):
            with self.assertRaises(KeyboardInterrupt):
                self.launch(self.home / "interrupted")
        with patch.object(experiment_run, "attempt") as client:
            with self.assertRaisesRegex(ValueError, "reservation"):
                self.launch(self.home / "again")
            client.assert_not_called()
