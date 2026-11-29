"""Exercise paired trials, client failures and archival without consuming model usage."""

import csv
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SUITE = Path(__file__).resolve().parent
REPO = SUITE.parents[2]


class MatrixTest(unittest.TestCase):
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
            command = [sys.executable, str(SUITE / "matrix.py"), "--results-dir", str(results)]
            # When two models run both conditions at each effort.
            run = subprocess.run(command + ["--provider", "anthropic", "--models-config", str(settings),
                                            "--model", "model-a", "--model", "model-b",
                                            "--effort", "low", "--effort", "high"], env=environment,
                                 capture_output=True, text=True)
            # Then all eight attempts, including both errors, are archived.
            self.assertEqual(1, run.returncode, run.stderr)
            snapshot, = results.iterdir()
            details = json.loads((snapshot / "details.json").read_text())
            self.assertEqual(8, len(details))
            with (snapshot / "summary.csv").open() as stream:
                summary = list(csv.DictReader(stream))
            for row, detail in zip(summary, details):
                with self.subTest(row=row):
                    self.assertEqual(row["requested_model"], row["effective_root_model"])
                    self.assertEqual("", row["effective_root_effort"])
                    self.assertEqual("unverified", row["task_status"])
                    self.assertEqual("unverified", row["findings_status"])
                    self.assertEqual("", row["selection_status"])
                    self.assertEqual("0.25", row["cost_usd"])
                    self.assertIn(f"{row['requested_model']} {row['recommendation']}", detail["answer"])
                    self.assertIn("sources/sv.txt", detail["input_sha256"])
                    self.assertEqual("runner", detail["fixture_sha256_source"])
                    self.assertEqual([row["requested_model"]], detail["client_observations"]["observed_root_models"])
                    self.assertEqual(row["requested_effort"], detail["requested_child_effort"])
                    self.assertIn(row["requested_effort"], detail["answer"])
            self.assertEqual(2, sum(row["execution"] == "client_error" for row in summary))

            # Given a saved trace and an independent review after the provider disappears.
            client.unlink()
            raw, = root.glob("research-matrix-*")
            first = raw / "001-present"
            (first / "assessment.json").write_text(json.dumps({
                "review": {"status": "fail", "evidence": "The test client's trace contains no reviewer."}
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
            self.assertEqual("0.25", new["summary"]["cost_usd"])
            original = next(row for row in details if row["trace_sha256"] == new["trace_sha256"])
            self.assertEqual("unverified", original["summary"]["task_status"])
            self.assertEqual(original["summary"]["started_at_utc"], new["summary"]["started_at_utc"])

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
            result = subprocess.run([sys.executable, str(SUITE / "matrix.py"), "--provider", "anthropic",
                                     "--models-config", str(settings),
                                     "--results-dir", temp], capture_output=True, text=True, env=env)
            # Then the preflight exits before creating any run.
            self.assertEqual(2, result.returncode)
            self.assertIn("--models-config", result.stderr)
            self.assertEqual([settings], list(root.iterdir()))


if __name__ == "__main__":
    unittest.main()
