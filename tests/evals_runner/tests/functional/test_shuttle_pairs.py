"""Exercise the offline CLI without a model client or Docker daemon."""
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[4]


class ShuttlePreview(unittest.TestCase):
    def run_cli(self, *args):
        return subprocess.run([sys.executable, "-m", "interfaces.shuttle_pairs", *args],
                              env=dict(os.environ, PYTHONPATH=str(ROOT / "tests/evals_runner/src")),
                              cwd=ROOT, text=True, capture_output=True, timeout=30)

    def test_both_pinned_launchers_and_no_paid_switch(self):
        # given / when
        result = self.run_cli("preview")
        # then
        self.assertEqual(result.returncode, 0, result.stderr)
        design = json.loads(result.stdout)
        self.assertEqual(design["protocol_hash"], "73d96bef24d3086ba1a239cf4b548f892e0ece13d40540112db710008f981177")
        rows = design["runs"]
        self.assertEqual(len(rows), 12)
        self.assertEqual([row["launcher"] for row in rows[:2]], ["ai-runner", "bin/ai-runner"])
        self.assertEqual([row["team"] for row in rows[::2]], ["P1", "P4", "P5", "P2", "P3", "P6"])
        self.assertTrue(all(row["observed"] is None for row in rows))
        self.assertNotEqual(self.run_cli("--live").returncode, 0)

    def test_historical_export_preserves_partial_prices_and_usage(self):
        # given / when
        result = self.run_cli("history")
        # then
        self.assertEqual(result.returncode, 0, result.stderr)
        rows = json.loads(result.stdout)["observations"]
        decisions = [row for row in rows if row["kind"] == "decision"]
        self.assertEqual(len(decisions), 1008)
        self.assertEqual(sum(row["usd"] is None for row in decisions), 18)
        self.assertIsNone(decisions[0]["input"])
        self.assertEqual(rows[-1]["output"], 35593)

    def test_no_evidence_is_not_free_and_invalid_binding_is_rejected(self):
        # given
        import tempfile
        with tempfile.TemporaryDirectory() as work:
            # when
            result = self.run_cli("collect", work)
            # then
            self.assertEqual(result.returncode, 0, result.stderr)
            report = json.loads(result.stdout)
            self.assertEqual(len(report["pairs"]), 6)
            self.assertIsNone(report["runs"][0]["team_usage"]["estimated_usd"])
            # when
            (Path(work) / "1.json").write_text('{"run": "wrong"}')
            # then
            self.assertNotEqual(self.run_cli("collect", work).returncode, 0)

    def test_partial_run_keeps_charges_private_ids_out_and_rejects_changed_source(self):
        # given
        from hashlib import sha256
        from tempfile import TemporaryDirectory
        with TemporaryDirectory() as work:
            folder = Path(work) / "1"
            folder.mkdir()
            plan = json.loads(self.run_cli("preview").stdout)
            row = plan["runs"][0]
            settings = row["requested"]
            resolved = {k: settings[k] for k in ("planner", "coordinator", "implementer")}
            resolved["reviewer"] = settings["plan-review"]
            base = "10ce6a241d59ecc97e6745864b4ffdfc84ea15ca"
            saved = dict(row, resolved=resolved, run="private-run")
            manifest = json.dumps(dict(plan, base=base, runs=[saved]))
            (folder / "manifest.json").write_text(manifest)
            binding = dict(run="private-run", base=base, manifest_sha256=sha256(manifest.encode()).hexdigest())
            session = dict(id="private-session", attempt="private-attempt", role="planner")
            export = json.dumps(dict(binding=binding, source="client-export", sessions=[
                dict(session, observed=settings["planner"], complete=True, seconds=10,
                     responses=[], charge_usd="1.25")]))
            (folder / "export.json").write_text(export)
            record = dict(binding=binding, state="partial", closed=False, inventory=[session],
                          export_sha256=sha256(export.encode()).hexdigest())
            (Path(work) / "1.json").write_text(json.dumps(record))
            # when
            result = self.run_cli("collect", work)
            # then
            self.assertEqual(result.returncode, 0, result.stderr)
            row = json.loads(result.stdout)["runs"][0]
            self.assertIsNone(row["team_usage"]["charge_usd"])
            self.assertEqual(row["verified_partial"]["charge_usd"], "1.25")
            self.assertNotIn("private-", result.stdout)
            # when / then
            (folder / "export.json").write_text(export + " ")
            self.assertNotEqual(self.run_cli("collect", work).returncode, 0)

    def test_flat_history_has_one_line_per_attempt_and_separate_settings(self):
        # given / when
        result = self.run_cli("history", "--csv")
        # then
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(result.stdout.splitlines()), 1013)
        self.assertIn("observed_model,observed_effort", result.stdout.splitlines()[0])

    def test_audit_requires_all_twelve_real_previews(self):
        # given
        from tempfile import TemporaryDirectory
        with TemporaryDirectory() as work:
            # when
            result = self.run_cli("audit", work)
            # then
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("manifest.json", result.stderr)

    def test_scenarios_use_legacy_usage_without_claiming_savings(self):
        # given / when
        result = self.run_cli("scenarios")
        # then
        self.assertEqual(result.returncode, 0, result.stderr)
        scenarios = json.loads(result.stdout)
        self.assertEqual(scenarios["C-medium"]["batch_usd"], "21.4882012")
        self.assertEqual(scenarios["D-medium"]["batch_usd"], "34.8280448")

    def test_extract_uses_only_the_named_cell(self):
        # given
        from integration.test_delivery_team import Session
        from tempfile import TemporaryDirectory
        with TemporaryDirectory() as work:
            folder = Path(work) / "1"
            folder.mkdir()
            client = Session(folder)
            client.home.rename(folder / "codex-home")
            client.run.rename(folder / "traces")
            ledger = folder.with_suffix(".json")
            ledger.write_text(json.dumps(dict(binding={"run": "one"}, inventory=[
                dict(id="root", attempt="first", role="coordinator", seconds=10)])))
            # when / then: the client DB still points to an unavailable rollout
            self.assertNotEqual(self.run_cli("extract", ledger).returncode, 0)
            # when: restore the original client path under the isolated home
            (folder / "home").symlink_to(folder / "codex-home")
            result = self.run_cli("extract", ledger)
            # then
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout)["sessions"][0]["responses"][0]["output"], 10)
