"""Verify matrix selection and admission through the CLI and isolated participant stub."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from fixtures.decision_cli import MatrixFixture
from functional.test_evaluate import ATTEMPTS


RULES = ("architecture", "booking-verification", "collection-recovery")
OPTIONS = ("--live", "--suite", "rules", "--tier", "standard", "--effort", "low", "--jobs", "2")

# Hold the first rules case until the second case's first result is durable.
# Each stub appends its positive slot number on entry and its negative on exit.
GATE = '''
    import atexit
    import time

    slot = int(Path.cwd().parent.name)
    batch = Path.cwd().parents[1] / "batch.json"
    events = directory / "events"

    def log(number):
        with events.open("a") as out:
            print(number, file=out)

    def await_condition(ready):
        deadline = time.monotonic() + 8
        while not ready():
            if time.monotonic() >= deadline:
                raise TimeoutError("Participant gate did not open")
            time.sleep(0.01)

    log(slot)
    atexit.register(log, -slot)
    if slot == 1:
        await_condition(lambda: batch.exists() and json.loads(batch.read_text())["records"][2] is not None)
    if slot == 3:
        await_condition(lambda: "1" in events.read_text().splitlines())
        if (directory / "fail-third").exists():
            return 23
'''


class ParallelMatrix(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.fixture = MatrixFixture(Path(directory.name).resolve())

    def gate_participants(self):
        self.fixture.use_decision_cases(*(f"rules/{name}.json" for name in RULES))
        stub = self.fixture.bin / "codex"
        marker = '    if (directory / "fail").exists():'
        self.assertIn(marker, stub.read_text())
        stub.write_text(stub.read_text().replace(marker, GATE + marker))

    def test_modes_select_the_expected_tiers_efforts_and_filtered_counts_offline(self):
        # Given the three scopes and a single paired rule case.
        tiers = ["lightweight", "standard", "advanced", "frontier"]
        for mode, selected, efforts in (("quick", tiers[:2], ["low"]), ("screening", tiers, ["low"]),
                                        ("full", tiers, ["low", "medium", "high"])):
            with self.subTest(mode=mode):
                # When planning both the entire catalog and one case.
                options = ("--plan", "--mode", mode, "--jobs", "4")
                full = self.fixture.invoke(*options)
                one = self.fixture.invoke(*options, "--suite", "rules", "--case", RULES[0])
                # Then the mode selects the same configurations without contacting a client.
                for result, size in ((full, ATTEMPTS), (one, 2)):
                    self.assertEqual(0, result.returncode, result.stderr)
                    self.assertIn(f"{size * len(selected) * len(efforts)} attempts", result.stdout)
                    rows = [line.split(" · ") for line in result.stdout.splitlines()]
                    settings = {row[0]: row[2] for row in rows if row[0] in tiers}
                    self.assertEqual(dict.fromkeys(selected, ", ".join(efforts)), settings)
        self.assertFalse((self.fixture.bin / "version-check").exists())
        self.assertEqual([], self.fixture.calls())

    def test_invalid_concurrency_and_conflicting_selectors_fail_before_launch(self):
        # Given a live request with invalid or conflicting options.
        for args in (("--jobs", "0"), ("--jobs", "-2"), ("--jobs", "1.5"), ("--mode", "invalid"),
                     ("--mode", "quick", "--tier", "standard"), ("--mode", "full", "--effort", "low")):
            with self.subTest(args=args):
                # When parsing the request, then even the client version check is skipped.
                run = self.fixture.invoke("--live", "--suite", "rules", "--case", RULES[0], *args)
                self.assertNotEqual(0, run.returncode)
        self.assertFalse((self.fixture.bin / "version-check").exists())
        self.assertEqual([], self.fixture.calls())

    def test_parallel_cases_finish_out_of_order_with_bounded_sessions_and_canonical_replay(self):
        # Given two slots with the first blocked until the second completes.
        self.gate_participants()
        # When running all rule cases.
        run = self.fixture.invoke(*OPTIONS)
        self.assertEqual(0, run.returncode, run.stderr + run.stdout)
        # Then two distinct cases overlap, with neither oversubscription nor intra-case overlap.
        events = [int(n) for n in (self.fixture.bin / "events").read_text().splitlines()]
        self.assertCountEqual([1, 3], events[:2])
        self.assertEqual(-3, events[2])
        active = set()
        for slot in events:
            if slot < 0:
                active.remove(-slot)
            else:
                active.add(slot)
                self.assertLessEqual(len(active), 2)
        self.assertFalse(active)
        root = self.fixture.batch(run)
        records = json.loads((root / "001/batch.json").read_text())["records"]
        self.assertEqual(len(RULES) * 2, len(self.fixture.calls()))
        for index, name in enumerate(RULES):
            first = index * 2 + 1
            self.assertLess(events.index(-first), events.index(first + 1))
            expected = ["plain", "rules"] if index % 2 == 0 else ["rules", "plain"]
            pair = records[first - 1:first + 1]
            self.assertEqual([(name, c) for c in expected], [(r["case"], r["condition"]) for r in pair])
        # And replay without the client reproduces the complete report.
        (self.fixture.bin / "codex").unlink()
        replay = self.fixture.invoke("--collect", root)
        self.assertEqual(0, replay.returncode, replay.stderr)
        self.assertEqual((root / "summary.md").read_text(), replay.stdout)

    def test_client_failure_stops_admission_and_drains_the_other_session(self):
        # Given one failing session and one blocked until the failure is recorded.
        self.gate_participants()
        (self.fixture.bin / "fail-third").touch()
        # When the second case fails before the first case finishes.
        run = self.fixture.invoke(*OPTIONS)
        # Then both results survive without new calls or a partial report.
        self.assertNotEqual(0, run.returncode)
        self.assertIn("Raw runs: ", run.stdout, run.stderr)
        root = self.fixture.batch(run)
        records = json.loads((root / "001/batch.json").read_text())["records"]
        self.assertEqual(2, len(self.fixture.calls()))
        self.assertEqual({1: 0, 3: 23}, {i: r["exit_code"] for i, r in enumerate(records, 1) if r})
        self.assertFalse((root / "summary.md").exists())
