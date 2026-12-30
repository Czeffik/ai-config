"""Publish real delivery diagnostics offline from scripted client output and saved receipts."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

from infrastructure.artifacts import REPO
from infrastructure.report_store import show


class DiagnosticPublicationTests(unittest.TestCase):
    def setUp(self):
        root = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(root).resolve()
        self.repo = self.root / "repo"
        self.repo.mkdir()
        for name in ("config", "skills", "rules", "tests/evals_runner", "tests/evals/cases"):
            shutil.copytree(REPO / name, self.repo / name, ignore=shutil.ignore_patterns("__pycache__"))
        (self.repo / ".gitignore").write_text("__pycache__/\n")
        subprocess.run(["git", "init", "-q", self.repo], check=True)
        subprocess.run(["git", "-C", self.repo, "add", "."], check=True)
        subprocess.run(["git", "-C", self.repo, "-c", "user.name=Fixture", "-c",
                        "user.email=fixture@example.invalid", "commit", "-qm", "Fixture inputs"], check=True)
        self.suite = self.repo / "tests/evals"
        self.command = [sys.executable, self.repo / "tests/evals_runner/matrix.py",
                        "--results-dir", self.root / "archive"]
        self.env = dict(os.environ, PATH=str(self.root) + os.pathsep + os.environ["PATH"],
                        TMPDIR=str(self.root), PYTHONDONTWRITEBYTECODE="1",
                        CODEX_HOME=str(self.root / "no-database"))
        client = self.root / "claude"
        client.write_text(f"#!{sys.executable}\n" + """\
import json
import os
from pathlib import Path
import signal
import sys

if "--version" in sys.argv:
    print("2.7.1 (Claude Code)")
    sys.exit()

with Path(__file__).with_name("calls").open("a") as calls:
    calls.write("live\\n")
if changed := os.environ.get("CHANGE_MEASURED"):
    with Path(changed).open("a") as rule:
        rule.write("\\nChanged during the trial.\\n")
if parent := os.environ.get("STOP_MATRIX_PID"):
    trial = Path.cwd().parent
    invalid_second = os.environ.get("STOP_IN_EXTRACTION")
    if not invalid_second or trial.name.endswith("-extraction"):
        if invalid_second:
            with (trial / "prompt.txt").open("a") as prompt:
                prompt.write("\\nChanged during the trial.\\n")
        # Leave no blocked fixture if the matrix fails to stop its active trial.
        signal.alarm(5)
        os.kill(int(parent), signal.SIGINT)
        signal.pause()

model = sys.argv[sys.argv.index("--model") + 1]
if os.environ.get("MODEL_BREAKDOWN"):
    prices = {
        model: {"costBasis": "list", "costUSD": 0.2, "inputTokens": 150, "privateField": "Raw pricing details"},
        "worker-v2": {"costBasis": "managed", "costUSD": 0.1, "inputTokens": 40},
    }
    cost = 0.3
else:
    prices = {model: {"costBasis": "list"}}
    cost = 0.125
print(json.dumps({"type": "assistant", "message": {"model": model, "content": []}}))
print(json.dumps({"type": "result", "subtype": "success", "result": "Private trial answer",
                  "usage": {"input_tokens": 17, "output_tokens": 23, "cache_read_input_tokens": 70},
                  "total_cost_usd": cost, "modelUsage": prices}))
""")
        client.chmod(0o700)

    def raw(self, result):
        return Path(next(line.removeprefix("Raw runs: ") for line in result.stdout.splitlines()
                         if line.startswith("Raw runs: ")))

    def cli(self, *args, expected=0):
        result = subprocess.run([*self.command, *args], env=self.env, cwd=self.repo,
                                text=True, capture_output=True)
        self.assertEqual(expected, result.returncode, result.stdout + result.stderr)
        return result

    def live(self, case, *args, expected=0):
        return self.cli("--live", "--scenario", case, "--provider", "anthropic",
                        "--model", "claude-fixture", *args, expected=expected)

    def test_selective_diagnostic_collection_preserves_other_runs_and_replays(self):
        # Given real Git provenance, one published trial and one privately collected trial.
        self.live("translation", "--publish")
        latest = self.suite / "latest.json"
        existing = latest.read_bytes()
        result = self.live("extraction")
        trial, = self.raw(result).iterdir()
        self.assertEqual(existing, latest.read_bytes())

        # When publishing only the second trial and replaying its recorded evidence.
        self.cli("--collect", trial, "--publish")
        canonical = latest.read_bytes()
        self.cli("--collect", trial, "--publish")

        # Then its independent scope is added without republishing private data or starting a client.
        self.assertEqual(canonical, latest.read_bytes())
        summary = (self.suite / "skills.md").read_text()
        self.assertIn("research-topic/translation", summary)
        self.assertIn("research-topic/extraction", summary)
        self.assertIn("0.125", summary)
        scope = "diagnostic/research-topic/extraction"
        (published, _, _), = show(scope, self.suite)[scope]["rows"]
        self.assertEqual({"input_tokens": 17, "output_tokens": 23, "cache_read_input_tokens": 70},
                         published["details"]["usage"])
        self.assertNotIn(b"Private trial answer", canonical)
        self.assertEqual(["live", "live"], (self.root / "calls").read_text().splitlines())

        # And publication rejects changed usage or trace evidence before touching the canonical edition.
        path = trial / "run.json"
        original = path.read_text()
        metadata = json.loads(original)
        metadata["publication"]["accounting"]["cost_usd"] = "9.975"
        path.write_text(json.dumps(metadata))
        rejected = self.cli("--collect", trial, "--publish", expected=2)
        self.assertIn("Diagnostic accounting changed", rejected.stderr)
        self.assertEqual(canonical, latest.read_bytes())
        path.write_text(original)
        (trial / "trace.jsonl").write_text("{}\n")
        self.cli("--collect", trial, "--publish", expected=2)
        self.assertEqual(canonical, latest.read_bytes())

    def interrupt_matrix(self):
        wrapper = """import os
from pathlib import Path
import runpy
import signal
import sys
# Background shells may pass SIG_IGN to the Python interpreter.
signal.signal(signal.SIGINT, signal.default_int_handler)
os.environ["STOP_MATRIX_PID"] = str(os.getpid())
script = sys.argv.pop(1)
sys.path.insert(0, str(Path(script).parent / "src"))
runpy.run_path(script, run_name="__main__")
"""
        command = [sys.executable, "-c", wrapper, *self.command[1:], "--live", "--scenario", "translation",
                   "--scenario", "extraction", "--provider", "anthropic", "--model", "claude-fixture", "--publish"]

        return subprocess.run(command, env=self.env, cwd=self.repo, text=True, capture_output=True, timeout=20)

    def test_interrupted_live_matrix_publishes_partial_and_cancels_queued_trials(self):
        # Given a client that interrupts the matrix after its first launch.
        # When its parent receives the signal while the next selected scenario is queued.
        result = self.interrupt_matrix()

        # Then the original interruption reaches the caller and only observed partial evidence is published.
        self.assertNotEqual(0, result.returncode, result.stdout + result.stderr)
        report = (self.suite / "skills.md").read_text()
        self.assertIn("interrupted", report)
        self.assertNotIn("research-topic/extraction", report)
        self.assertNotIn("0.125", report)
        self.assertEqual(["live"], (self.root / "calls").read_text().splitlines())
        trial, = self.raw(result).iterdir()
        before = (self.suite / "latest.json").read_bytes()
        self.cli("--collect", trial, "--publish")
        self.assertEqual(before, (self.suite / "latest.json").read_bytes())


    def test_interruption_publishes_completed_trial_and_reports_invalid_trial(self):
        # Given a valid first trial and an extraction client that changes its prompt before interrupting.
        self.env["STOP_IN_EXTRACTION"] = "1"

        # When the parent handles SIGINT and recovers recorded evidence.
        result = self.interrupt_matrix()

        # Then the valid trial is published while extraction is explicitly rejected.
        self.assertNotEqual(0, result.returncode, result.stdout + result.stderr)
        self.assertIn("excluded diagnostic 002-extraction", result.stderr)
        self.assertIn("Diagnostic participant input changed", result.stderr)
        report = (self.suite / "skills.md").read_text()
        self.assertIn("research-topic/translation", report)
        self.assertNotIn("research-topic/extraction", report)
        before = (self.suite / "latest.json").read_bytes()
        self.cli("--collect", *sorted(self.raw(result).iterdir()), "--publish", expected=2)
        self.assertEqual(before, (self.suite / "latest.json").read_bytes())

    def test_dirty_measured_revision_excludes_live_trial_and_later_collection(self):
        # Given the client edits a tracked evaluation input before returning billable usage.
        self.env["CHANGE_MEASURED"] = str(self.repo / "rules/collaboration.md")

        # When publication checks the measured revision after the call.
        result = self.live("translation", "--publish", expected=1)

        # Then even offline collection cannot attribute that receipt to the old revision.
        self.assertIn("excluded diagnostic", result.stderr)
        latest = self.suite / "latest.json"
        self.assertFalse(latest.exists())
        trial, = self.raw(result).iterdir()
        subprocess.run(["git", "restore", "rules/collaboration.md"], cwd=self.repo, check=True)
        self.cli("--collect", trial, "--publish", expected=2)
        self.assertFalse(latest.exists())

    def test_codex_trace_records_root_usage_without_sqlite_or_inferred_cost(self):
        # Given a local CLI double emitting a completed turn and no session database.
        client = self.root / "codex"
        client.write_text(f"#!{sys.executable}\n" + """\
import json
import sys
from pathlib import Path

if "--version" in sys.argv:
    print("codex-cli 1.2.3")
    sys.exit()

Path(sys.argv[sys.argv.index("-o") + 1]).write_text("Private trial answer")
for event in ({"type": "thread.started", "thread_id": "fixture-thread"},
              {"type": "turn.completed", "usage": {"input_tokens": 101, "cached_input_tokens": 40,
                                                  "output_tokens": 12}}):
    print(json.dumps(event))
""")
        client.chmod(0o700)

        # When publishing the actual matrix run from the scripted CLI.
        self.cli("--live", "--scenario", "translation", "--provider", "openai",
                 "--model", "gpt-6.3-astra", "--publish")

        # Then the CLI turn survives as coordinator evidence and total spend stays unknown.
        scope = "diagnostic/research-topic/translation"
        observed, = show(scope, self.suite)[scope]["partials"]
        self.assertIsNone(observed["usd"])
        actor, = observed["details"]["agents"]
        self.assertEqual("coordinator", actor["role"])
        turn, = actor["segments"]
        self.assertEqual({"input_tokens": 101, "cached_input_tokens": 40, "output_tokens": 12}, turn["usage"])

    def test_undated_reported_prices_preserve_costs_without_repeat_delta(self):
        # Given comparable completed trials with the same reported price label and no date.
        first = self.live("translation")
        second = self.live("translation")
        trials = [next(self.raw(result).iterdir()) for result in (first, second)]
        for trial in trials:
            rubric = json.loads((trial / "run.json").read_text())["rubric"]
            (trial / "assessment.json").write_text(json.dumps({
                criterion: {"status": "pass", "evidence": "Fixture assessment"} for criterion in rubric
            }))

        # When each independently assessed trial is published in turn.
        for trial in trials:
            self.cli("--collect", trial, "--publish")

        # Then the reported total remains visible without an eligible cost comparison.
        scope = "diagnostic/research-topic/translation"
        row, = show(scope, self.suite)[scope]["rows"]
        current, _, prior = row
        self.assertEqual("0.125", current["usd"])
        self.assertEqual("reported", current["details"]["price_kind"])
        self.assertIsNone(current["basis"])
        self.assertTrue(prior is None or prior[1] is None)


    def test_claude_cost_breakdown_round_trips_at_model_scope(self):
        # Given the CLI reports a cumulative cost and a separate price for each model.
        self.env["MODEL_BREAKDOWN"] = "1"

        # When the real adapter and publication path process that trace.
        self.live("translation", "--publish")

        # Then the compact report retains the total and the allowlisted breakdown.
        scope = "diagnostic/research-topic/translation"
        observed, = show(scope, self.suite)[scope]["partials"]
        self.assertEqual("0.3", observed["usd"])
        self.assertEqual([
            {"model": "claude-fixture", "usd": "0.2", "price_kind": "reported", "price_basis": "list"},
            {"model": "worker-v2", "usd": "0.1", "price_kind": "reported", "price_basis": "managed"},
        ], observed["details"]["model_costs"])
        self.assertTrue(all("usd" not in agent for agent in observed["details"]["agents"]))
        self.assertNotIn(b"Raw pricing details", (self.suite / "latest.json").read_bytes())

    def test_sigint_during_final_accounting_preserves_the_saved_trace(self):
        # Given a real runner that receives SIGINT after the scripted client has finished.
        wrapper = """import os
from pathlib import Path
import signal
import sys
sys.path.insert(0, str(Path(sys.argv.pop(1)).parent / "src"))
import infrastructure.run as run
from interfaces.run import main

signal.signal(signal.SIGINT, signal.default_int_handler)
account = run.claude_trace_accounting

def interrupt_once(trace):
    run.claude_trace_accounting = account
    os.kill(os.getpid(), signal.SIGINT)
    raise AssertionError("SIGINT was not handled")

run.claude_trace_accounting = interrupt_once
sys.exit(main())
"""
        trial = self.root / "trial"
        command = [sys.executable, "-c", wrapper, str(self.command[1].with_name("run.py")),
                   "--live", "translation", "--provider", "anthropic",
                   "--model", "claude-fixture", "--run-dir", str(trial)]

        # When the runner exits interrupted and collection publishes the result twice.
        result = subprocess.run(command, env=self.env, cwd=self.repo, text=True, capture_output=True, timeout=20)
        self.assertNotEqual(0, result.returncode, result.stdout + result.stderr)
        self.assertIn("KeyboardInterrupt", result.stderr)
        self.cli("--collect", trial, "--publish")
        latest = self.suite / "latest.json"
        original = latest.read_bytes()
        self.cli("--collect", trial, "--publish")

        # Then the known cost and usage survive once, with the interruption status.
        scope = "diagnostic/research-topic/translation"
        observed, = show(scope, self.suite)[scope]["partials"]
        self.assertEqual("interrupted", observed["status"])
        self.assertEqual("0.125", observed["usd"])
        self.assertEqual(23, observed["details"]["usage"]["output_tokens"])
        self.assertEqual(["live"], (self.root / "calls").read_text().splitlines())
        self.assertEqual(original, latest.read_bytes())
