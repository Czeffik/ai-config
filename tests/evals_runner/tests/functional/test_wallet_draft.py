"""Draft the page and charts from synthetic experiment checkpoints. No participant is launched."""

import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from domain.wallet_trends import ARMS
from infrastructure.artifacts import RUNNER
from domain.continuation import remaining_plan, reservation
from infrastructure.experiment_series import inspect_definition
from infrastructure.experiment_store import begin, checkpoint, start, writer
from tests.fixtures.wallet_definition import WALLET
from interfaces.wallet_charts import chart


class WalletDraft(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.output = self.home / "draft"
        self.series = self.home / "series"
        self.series.mkdir(mode=0o700)
        self.blocks = []
        for plan in inspect_definition(WALLET)["blocks"]:
            root = self.series / plan["config"]["block"]
            root.mkdir(mode=0o700)
            with writer(root):
                batch = start(root, plan, "live")
            for entry in plan["matrix"]:
                begin(root, batch, entry)
            self.blocks.append(batch)
            checkpoint(root, batch)

    def invoke(self, *args):
        return subprocess.run(
            [sys.executable, "-B", RUNNER / "evaluate.py", "draft", WALLET,
             self.series / "workflows", self.output, "--models", self.series / "models", "--date", "2099-12-31", *args],
            cwd=self.home, text=True, capture_output=True, timeout=30)

    def test_only_public_metrics_reach_a_new_private_draft_even_on_interruption(self):
        # Given private participant material and an incomplete session with a known price.
        batch = self.blocks[0]
        row = batch["attempts"][0]
        row["gaps"] = ["PRIVATE_EXPLANATION"]
        row["sessions"] = [dict(phase="planning", role="PRIVATE_ROLE", session="PRIVATE_ID", seconds=3.0,
                                input=100, cached_input=0, output=10, reasoning=0, responses=None,
                                observed={}, error="PRIVATE_ERROR")]
        batch["attempts"][1]["sessions"] = [dict(row["sessions"][0], observed={"model": "PRIVATE_MODEL"})]
        checkpoint(self.series / "workflows", batch)
        original = (WALLET.parent / "readme.md").read_bytes()
        # When an agent drafts the report through the public CLI.
        result = self.invoke()
        # Then all attempts are visible, with no fabricated grade, unverified price or private text.
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual("", result.stdout)
        self.assertEqual(0, self.output.stat().st_mode & 0o077)
        self.assertEqual({"manifest.json", "readme.md", "history.json", "scores.svg", "usd.svg", "tokens.svg"},
                         {path.name for path in self.output.iterdir() if not path.name.startswith(".")})
        data = json.loads((self.output / "history.json").read_text())
        self.assertIsNone(data["rounds"][-1]["usd"]["plain"])
        self.assertIsNone(data["rounds"][-1]["tokens"]["plain"])
        self.assertIsNone(data["rounds"][-1]["scores"]["plain"])
        for path in self.output.iterdir():
            self.assertNotIn("PRIVATE_", path.read_text())
        page = (self.output / "readme.md").read_text()
        self.assertIn("7 originals", page)
        self.assertIn("No task token threshold applied.", page)
        self.assertIn("No human release sign-off was required.", page)
        self.assertIn("0.00015*", page)
        self.assertIn("| interrupted | — | — |", page)
        self.assertNotIn("Charge and refund prepaid purchases", page)
        self.assertEqual(original, (WALLET.parent / "readme.md").read_bytes())
        # And another invocation cannot replace the operator's draft.
        self.assertNotEqual(0, self.invoke().returncode)
        self.assertEqual(page, (self.output / "readme.md").read_text())

    def test_a_separate_block_can_only_fill_the_exact_undispatched_tail(self):
        # Given a third private run of the last arm with the same shared inputs and variant as the first.
        batch = self.blocks[0]
        original = self.series / "workflows"
        remaining = self.series / "remaining"
        remaining.mkdir(mode=0o700)
        stopped = {**batch, "attempts": batch["attempts"][:-1]}
        tail = remaining_plan(stopped, stopped["plan"])
        with writer(remaining):
            followup = start(remaining, tail, "live", original)
        entry, = tail["matrix"]
        stopped = reservation(stopped, followup, entry)
        begin(remaining, followup, entry)
        checkpoint(remaining, followup)

        # When that arm already ran, then even the same variant cannot replace a stopped original.
        duplicate = self.invoke("--remaining", remaining)
        self.assertIn("undispatched", duplicate.stderr)
        self.assertFalse(self.output.exists())

        # When it never started, then the new plan is recorded and each original counts once.
        checkpoint(original, stopped)
        completed = self.invoke("--remaining", remaining)
        self.assertEqual(0, completed.returncode, completed.stderr)
        page = (self.output / "readme.md").read_text()
        self.assertIn(followup["plan"]["plan_sha256"], page)
        self.assertIn("7 originals", page)

    def test_a_registered_last_attempt_is_not_a_completed_block_while_dispatch_is_active(self):
        # Given every planned attempt is registered, but the last block still has an active writer.
        with writer(self.series / "models"):
            # When the operator asks for a draft, then the comparison cannot read transient evidence.
            result = self.invoke()
            self.assertNotEqual(0, result.returncode)
            self.assertIn("already writing", result.stderr)
            self.assertFalse(self.output.exists())

    def test_fixture_controls_do_not_enter_live_history(self):
        # Given a synthetic offline block beside a live one.
        self.blocks[1]["mode"] = "offline"
        checkpoint(self.series / "models", self.blocks[1])
        # When the agent selects this pair, then there are no output files.
        result = self.invoke()
        self.assertNotEqual(0, result.returncode)
        self.assertIn("live Wallet blocks", result.stderr)
        self.assertFalse(self.output.exists())


class PublishedWallet(unittest.TestCase):
    def test_latest_revision_and_all_charts_follow_the_committed_history(self):
        # Given the compact series of original rounds.
        folder = WALLET.parent / "report"
        history = json.loads((folder / "history.json").read_text())
        # When reading the published report, then the template has been completed and the images agree.
        page = (WALLET.parent / "readme.md").read_text()
        self.assertNotIn("{{", page)
        latest = history["rounds"][-1]
        self.assertIn(latest["revision"], page)
        table = page.split("## Latest results")[1].split("## Trends")[0]
        for name, label in ARMS.items():
            cells, = [line.split(" | ") for line in table.splitlines()
                      if line.startswith(f"| {label} · R{latest['round']} |")]
            score = latest["scores"][name]
            self.assertEqual("—" if score is None else f"{score}/9", cells[2])
            cost = cells[-1].removesuffix(" |")
            self.assertEqual(latest["usd"][name], None if cost == "—" or cost.endswith("*") else cost)
            tokens = cells[-2]
            self.assertEqual(latest["tokens"][name], None if tokens == "—" or tokens.endswith("*")
                             else int(tokens.replace(",", "")))
        for metric in ("scores", "usd", "tokens"):
            self.assertIn(f"](report/{metric}.svg)", page)
            self.assertEqual(chart(history, metric), (folder / f"{metric}.svg").read_text())
