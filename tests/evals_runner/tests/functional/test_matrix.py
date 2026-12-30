"""Exercise paired trials, client failures and archival without consuming model usage."""

import csv
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


from infrastructure.artifacts import REPO, RUNNER


class MatrixTest(unittest.TestCase):
    def test_report_defaults_to_free_offline_output_and_keeps_unknown_costs(self):
        with tempfile.TemporaryDirectory() as temp:
            # Given a completed snapshot with an unpriced client error.
            results = Path(temp)
            directory = results / "snapshot-1-2026-11-29T100001Z-100002-fixture"
            directory.mkdir()
            sample = {"case": "routing", "provider": "test", "requested_model": "coordinator",
                      "requested_effort": "low", "effective_root_model": None, "effective_root_effort": None,
                      "recommendation": "present", "execution": "client_error", "task_status": "unverified",
                      "seconds": 1.5, "cost_usd": None, "price_basis": None,
                      "started_at_utc": "2026-11-29T10:00:00+00:00"}
            details = directory / "details.json"
            trial = {"summary": sample, "time_source": "runner", "snapshot_version": 1,
                     "exit_code": 1, "input_sha256": {}}
            details.write_text(json.dumps([trial]))
            older = results / "snapshot-1-2026-11-29T100001Z-100001-zzzz"
            legacy = results / "2026-11-29T100001Z-100003-zzzz"
            for prior in (older, legacy):
                prior.mkdir()
            (older / "details.json").write_text(json.dumps([trial | {"summary": dict(sample, seconds=9)}]))
            legacy_report = legacy / "details.json"
            cli = [sys.executable, str(RUNNER / "matrix.py")]
            # When the CLI reads the latest snapshot without live flags.
            offline = subprocess.run(cli + ["--results-dir", temp], capture_output=True, text=True)
            # Then missing costs are explicit and the recorded status is preserved.
            self.assertEqual(0, offline.returncode, offline.stderr)
            self.assertIn("| unverified | 1 | 0 | — | 1.5 |", offline.stdout)
            self.assertIn("Client errors total 1", offline.stdout)
            self.assertNotIn("0.00", offline.stdout)
            self.assertIn("| — | — |", offline.stdout)
            explicit = subprocess.run(cli + ["--report", str(details)], capture_output=True, text=True)
            self.assertEqual(offline.stdout, explicit.stdout)
            complete = trial | {"summary": dict(sample, cost_usd="1.10", task_status="pass", execution="completed"),
                                "exit_code": 0, "grading_version": 1, "fixture_sha256_source": "runner",
                                "fixture_sha256": "fixture hash", "input_sha256": {"prompt.txt": "prompt hash"},
                                "trace_sha256": "trace hash"}
            # An old snapshot can have current-looking grading and input fields with no version marker.
            legacy_report.write_text(json.dumps([{key: value for key, value in complete.items()
                                                  if key != "snapshot_version"}]))
            old_report = subprocess.run(cli + ["--report", str(legacy_report)], capture_output=True, text=True)
            self.assertEqual(2, old_report.returncode, old_report.stderr)
            self.assertIn("research snapshot version", old_report.stderr)
            self.assertEqual(offline.stdout, subprocess.run(cli + ["--results-dir", temp], capture_output=True,
                                                           text=True, check=True).stdout)
            # When a fully priced batch includes one verified pass and one unverified attempt.
            details.write_text(json.dumps([trial | {"summary": dict(sample, cost_usd="2.55")}, complete]))
            priced = subprocess.run(cli + ["--report", str(details)], capture_output=True, text=True)
            self.assertEqual(0, priced.returncode, priced.stderr)
            # Then the cost per pass includes both attempts.
            self.assertIn("| 3.65 | 3.65000000 |", priced.stdout)
            for replacement, message in (
                ({"summary": dict(sample, execution="unknown"), "input_sha256": []}, "execution state"),
                ({"summary": []}, "snapshot summary"),
                ({"summary": dict(sample, seconds={})}, "duration or price"),
                ({"input_sha256": []}, "input hashes"),
            ):
                with self.subTest(replacement=replacement):
                    details.write_text(json.dumps([trial | replacement]))
                    invalid = subprocess.run(cli + ["--report", str(details)], capture_output=True, text=True)
                    self.assertEqual(2, invalid.returncode, invalid.stderr)
                    self.assertIn(message, invalid.stderr)
                    self.assertEqual("", invalid.stdout)
            for incomplete in (["--live"], ["--model", "coordinator"]):
                guarded = subprocess.run(cli + incomplete, capture_output=True, text=True)
                self.assertEqual(2, guarded.returncode)
            self.assertEqual([details], list(directory.iterdir()))

    def test_paired_trials_and_offline_regrading(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            # Given a client reporting team costs and two failing attempts.
            client = root / "claude"
            client.write_text(f"#!{sys.executable}\n" + '''
import json
import sys
from pathlib import Path
if "--version" in sys.argv:
    print("fixture client")
    sys.exit()
model = sys.argv[sys.argv.index("--model") + 1]
prompt = sys.stdin.read()
recommendations = json.loads(Path("config/models.json").read_text())["skills"]["research-topic"]["recommendations"]
condition = "present" if "anthropic" in recommendations else "absent"
failed = model == "model-b" and condition == "absent"
print(json.dumps({"type": "assistant", "message": {"model": model, "content": []}}))
print(json.dumps({"type": "result", "subtype": "error" if failed else "success",
                  "result": f"{model} {condition} {prompt}", "total_cost_usd": 0.25,
                  "modelUsage": {model: {"costBasis": "list", "costUSD": 0.25}}}))
''')
            client.chmod(0o700)
            environment = dict(os.environ, PATH=str(root) + os.pathsep + os.environ["PATH"],
                               TMPDIR=str(root), PYTHONDONTWRITEBYTECODE="1")
            config = json.loads((REPO / "config/models.json").read_text())
            recommendations = config["skills"]["research-topic"]["recommendations"]
            recommendations["anthropic"] = dict(recommendations["openai"])
            settings = root / "models.json"
            settings.write_text(json.dumps(config))
            results = root / "archive"
            command = [sys.executable, str(RUNNER / "matrix.py"), "--results-dir", str(results)]
            # When two models run both conditions at each effort.
            run = subprocess.run(command + ["--live", "--provider", "anthropic", "--models-config", str(settings),
                                            "--model", "model-a", "--model", "model-b",
                                            "--effort", "low", "--effort", "high"], env=environment,
                                 capture_output=True, text=True)
            # Then all eight attempts, including both errors, are archived.
            self.assertEqual(1, run.returncode, run.stderr)
            snapshot, = results.iterdir()
            details = json.loads((snapshot / "details.json").read_text())
            self.assertEqual(8, len(details))
            markdown = subprocess.run([sys.executable, str(RUNNER / "matrix.py"), "--report", str(snapshot / "details.json")],
                                      capture_output=True, text=True, env=environment)
            self.assertEqual(0, markdown.returncode, markdown.stderr)
            self.assertEqual(markdown.stdout, (snapshot / "summary.md").read_text())
            self.assertIn("Client errors total 2", markdown.stdout)
            with (snapshot / "summary.csv").open() as stream:
                summary = list(csv.DictReader(stream))
            for row, detail in zip(summary, details):
                with self.subTest(row=row):
                    self.assertEqual(row["requested_model"], row["effective_root_model"])
                    self.assertEqual("", row["effective_root_effort"])
                    # The echo client returns the prompt rather than the requested findings.
                    expected = "unverified" if row["execution"] == "client_error" else "fail"
                    self.assertEqual(expected, row["task_status"])
                    self.assertEqual(expected, row["findings_status"])
                    self.assertEqual("", row["selection_status"])
                    self.assertEqual("0.25", row["cost_usd"])
                    self.assertIn(f"{row['requested_model']} {row['recommendation']}", detail["answer"])
                    self.assertIn("sources/sv.txt", detail["input_sha256"])
                    self.assertEqual("runner", detail["fixture_sha256_source"])
                    self.assertEqual([row["requested_model"]], detail["client_observations"]["observed_root_models"])
                    self.assertEqual(row["requested_effort"], detail["requested_child_effort"])
                    self.assertIn(row["requested_effort"], detail["answer"])
            self.assertEqual(2, sum(row["execution"] == "client_error" for row in summary))

            # Given independent evidence of the missing effort after the provider disappears.
            client.unlink()
            raw, = root.glob("research-matrix-*")
            first = raw / "001-present"
            (first / "assessment.json").write_text(json.dumps({
                "routing": {"status": "pass", "evidence": "Separate settings log confirms effective effort."}
            }))
            # When the original trial is collected again.
            collected = subprocess.run(command + ["--collect", str(first)], env=environment,
                                       capture_output=True, text=True)
            # Then its revised grade keeps the original cost and execution identity.
            self.assertEqual(0, collected.returncode, collected.stderr)
            second, = set(results.iterdir()) - {snapshot}
            new, = json.loads((second / "details.json").read_text())
            self.assertEqual("fail", new["summary"]["task_status"])
            self.assertEqual("fail", new["summary"]["review_status"])
            self.assertEqual("pass", new["summary"]["routing_status"])
            self.assertEqual("0.25", new["summary"]["cost_usd"])
            original = next(row for row in details if row["trace_sha256"] == new["trace_sha256"])
            self.assertEqual("fail", original["summary"]["findings_status"])
            self.assertEqual("fail", original["summary"]["review_status"])
            self.assertEqual("unverified", original["summary"]["routing_status"])
            self.assertEqual(original["summary"]["started_at_utc"], new["summary"]["started_at_utc"])

            # Given an old record missing its grading inputs.
            metadata_path = first / "run.json"
            metadata = json.loads(metadata_path.read_text())
            del metadata["grading"]
            unsupported = json.dumps(metadata)
            metadata_path.write_text(unsupported)
            # When collection is requested, then it writes no snapshot or changes to the record.
            rejected = subprocess.run(command + ["--collect", str(first)], env=environment,
                                      capture_output=True, text=True)
            self.assertEqual(2, rejected.returncode, rejected.stderr)
            self.assertIn("Missing or unsupported grading protocol", rejected.stderr)
            self.assertEqual({snapshot, second}, set(results.iterdir()))
            self.assertEqual(unsupported, metadata_path.read_text())

    def test_missing_provider_recommendation_stops_before_launch(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            config = json.loads((REPO / "config/models.json").read_text())
            # Given a provider without a candidate recommendation.
            config["skills"]["research-topic"]["recommendations"].pop("anthropic", None)
            settings = root / "no-recommendation.json"
            settings.write_text(json.dumps(config))
            env = dict(os.environ, TMPDIR=temp, PYTHONDONTWRITEBYTECODE="1")
            # When its paired comparison is requested.
            result = subprocess.run([sys.executable, str(RUNNER / "matrix.py"), "--live", "--model", "worker", "--provider", "anthropic",
                                     "--models-config", str(settings),
                                     "--results-dir", temp], capture_output=True, text=True, env=env)
            # Then the preflight exits before creating any run.
            self.assertEqual(2, result.returncode)
            self.assertIn("--models-config", result.stderr)
            self.assertEqual([settings], list(root.iterdir()))

    def test_matrix_checks_later_grid_choices_before_any_launch(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            client = root / "codex"
            client.write_text("#!/bin/sh\ntouch \"$TMPDIR/client-started\"\n")
            client.chmod(0o700)
            config = json.loads((REPO / "config/models.json").read_text())
            settings = root / "settings.json"
            env = dict(os.environ, PATH=str(root) + os.pathsep + os.environ["PATH"], TMPDIR=temp)
            command = [sys.executable, str(RUNNER / "matrix.py"), "--live", "--scenario", "extraction",
                       "--model", "reader", "--models-config", str(settings),
                       "--effort", "low", "--effort", "high", "--results-dir", temp]
            for mappings, error in (
                ({"low": "low"}, "Unsupported effort 'high'"),
                ({"low": "low", "high": "low"}, "Efforts 'low' and 'high' both map to 'low'"),
            ):
                with self.subTest(mappings=mappings):
                    config["efforts"]["openai"]["codex"] = mappings
                    settings.write_text(json.dumps(config))
                    result = subprocess.run(command, capture_output=True, text=True, env=env)
                    self.assertEqual(2, result.returncode, result.stderr)
                    self.assertIn(error, result.stderr)
                    self.assertEqual({settings, client}, set(root.iterdir()))


if __name__ == "__main__":
    unittest.main()
