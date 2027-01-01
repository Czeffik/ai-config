from hashlib import sha256
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from infrastructure import delivery_checks
from infrastructure.python_grader import plugin_digest, qualify, run_plugin


IMAGE = os.environ.get("AI_EXPERIMENT_PYTHON_IMAGE")
PROMPT = "Deliver a file named answer.txt."
EXAMPLE_PLUGIN = '''\
import json
from pathlib import Path
import sys

request = json.load(sys.stdin)
answer = Path(request["path"]) / "answer.txt"
passed = answer.is_file() and answer.read_text().strip() == "ready"
print(json.dumps({
    "status": "pass" if passed else "fail",
    "score": 1 if passed else 0,
    "reason": "Check the delivered answer.",
    "evidence": "answer.txt contains ready." if passed else "The expected answer is missing.",
}))
'''


class PythonGraderFixture(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.directory = self.root / "experiment"
        self.directory.mkdir()
        self.plugin = self.directory / "graders/check.py"
        self.plugin.parent.mkdir()
        self.spec = {"name": "check", "python": "graders/check.py", "image": IMAGE or "sha256:" + "1" * 64,
                     "required": True, "evidence": "source", "range": [0, 1]}
        self.packet = self.root / "private" / "candidate"
        self.source = self.packet / "source"
        self.source.mkdir(parents=True)
        (self.source / "answer.txt").write_text("ready\n")
        (self.packet / "commits.txt").write_text("commit history only\n")
        (self.packet / "handoff.txt").write_text("saved response only\n")
        (self.packet.parent / "operator.txt").write_text("private")
        self.plugin.write_text(EXAMPLE_PLUGIN)


class PythonGraderFiles(PythonGraderFixture):
    def test_preview_fingerprints_bytes_without_executing_them(self):
        # Given Python source with an effect that would be visible if executed on the host.
        marker = self.root / "host-marker"
        self.plugin.write_text(f"open({str(marker)!r}, 'w').close()\n")
        # When capturing the fingerprint, then only its exact bytes are read.
        self.assertEqual(sha256(self.plugin.read_bytes()).hexdigest(), plugin_digest(self.directory, self.spec))
        self.assertFalse(marker.exists())

    def test_missing_escaping_or_redirected_plugin_files_are_rejected(self):
        # Given paths that bypass the selected experiment directory or do not name a regular source file.
        (self.directory / "redirect.py").symlink_to(self.plugin)
        (self.directory / "redirect-dir").symlink_to(self.plugin.parent)
        external = self.root / "external.py"
        external.write_text(EXAMPLE_PLUGIN)
        os.link(external, self.directory / "hard-link.py")
        os.mkfifo(self.directory / "pipe.py")
        # When previewing each location, then reject it before any container can run.
        for path in (str(self.plugin), "../external.py", "graders/../graders/check.py", "missing.py",
                     "graders", "redirect.py", "redirect-dir/check.py", "pipe.py", "hard-link.py"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                plugin_digest(self.directory, dict(self.spec, python=path))

    def test_drift_and_missing_evidence_are_distinct(self):
        # Given the earlier fingerprint, then a later edit must prevent grading before inspecting Docker.
        expected = plugin_digest(self.directory, self.spec)
        self.plugin.write_text(EXAMPLE_PLUGIN + "# changed\n")
        result = run_plugin(self.directory, self.spec, expected, self.packet, PROMPT)
        self.assertEqual("error", result["status"])
        self.assertIn("changed", result["reason"])
        # Given valid plugin bytes but an absent saved response, then record unavailable evidence.
        response = dict(self.spec, evidence="response")
        (self.packet / "handoff.txt").unlink()
        result = run_plugin(self.directory, response, plugin_digest(self.directory, response), self.packet, PROMPT)
        self.assertEqual("unverified", result["status"])
        self.assertIsNone(result["score"])

    def test_image_selection_requires_a_pinned_id(self):
        # Given a mutable tag, when qualifying it, then reject it before Docker discovery.
        with self.assertRaisesRegex(ValueError, "pinned"):
            qualify(dict(self.spec, image="python:3.12"))


@unittest.skipUnless(IMAGE, "requires AI_EXPERIMENT_PYTHON_IMAGE pointing to a local Python 3 image")
class IsolatedPythonGrader(PythonGraderFixture):
    @classmethod
    def setUpClass(cls):
        # Qualify the actual local image once without loading any plugin bytes.
        assert qualify({"image": IMAGE}) == IMAGE

    def run_grader(self, *, script=None, evidence="source"):
        if script is not None:
            self.plugin.write_text(script)
        spec = dict(self.spec, evidence=evidence)
        return run_plugin(self.directory, spec, plugin_digest(self.directory, spec), self.packet, PROMPT)

    def test_example_distinguishes_valid_pass_and_fail_and_repeats(self):
        # Given a successful source fixture, when running the copyable example, then it scores one.
        observed = self.run_grader()
        self.assertEqual(("pass", 1), (observed["status"], observed["score"]), observed)
        self.assertEqual(observed, self.run_grader())
        # Given a separate failing frozen fixture, then valid failure is distinct from execution error.
        (self.source / "answer.txt").write_text("waiting\n")
        observed = self.run_grader()
        self.assertEqual(("fail", 0), (observed["status"], observed["score"]), observed)

    def test_each_evidence_kind_has_only_its_read_only_files_and_no_network(self):
        # Given each evidence selector, load a check that makes benign observations about the actual sandbox.
        script = '''\
import json
import os
from pathlib import Path
import socket
import sys

request = json.load(sys.stdin)
print("Inspecting selected evidence", file=sys.stderr)
name, text = {
    "source": ("answer.txt", "ready"),
    "commits": ("commits.txt", "commit history only"),
    "response": ("response.txt", "saved response only"),
}[request["evidence"]]
desk = Path("/desk")
path = Path(request["path"])
active_interfaces = {name for _, name in socket.if_nameindex()
                     if int(Path(f"/sys/class/net/{name}/flags").read_text(), 16) & 1}
checks = {
    "only selected files": list(desk.iterdir()) == [desk / name],
    "selected contents": (path / name if path.is_dir() else path).read_text().strip() == text,
    "literal task contract": request["prompt"] == "Deliver a file named answer.txt.",
    "selected scale": request["range"] == [0, 1],
    "non-root user": os.getuid() != 0,
    "only loopback network active": active_interfaces <= {"lo"},
    "no IPv4 routes": len(Path("/proc/net/route").read_text().splitlines()) == 1,
    "read-only evidence": bool(os.statvfs("/desk").f_flag & os.ST_RDONLY),
    "read-only grader": bool(os.statvfs("/checks").f_flag & os.ST_RDONLY),
    "host environment hidden": "EXPERIMENT_PRIVATE_MARKER" not in os.environ,
    "operator data hidden": not (desk / "../operator.txt").exists(),
    "clean scratch": not Path("/tmp/isolated-marker").exists(),
}
Path("/tmp/isolated-marker").write_text("private scratch")
failures = [name for name, ok in checks.items() if not ok]
print(json.dumps({"status": "fail" if failures else "pass", "score": int(not failures),
                  "reason": "Checked controls.", "evidence": ", ".join(failures) or text}))
'''
        # When running with a host-only marker, then the script sees only the selected evidence.
        with patch.dict(os.environ, {"EXPERIMENT_PRIVATE_MARKER": "private"}):
            for kind in ("source", "commits", "response"):
                with self.subTest(kind=kind):
                    result = self.run_grader(script=script, evidence=kind)
                    self.assertEqual("pass", result["status"], result)
        self.assertEqual("ready\n", (self.source / "answer.txt").read_text())

    def test_protocol_errors_and_excessive_output_never_supply_points(self):
        # Given plugins with malformed, ambiguous or invalid output, and a process that exceeds the bound.
        programs = {
            "missing": "pass",
            "malformed": 'print("not a result")',
            "duplicate": 'print(\'{"status":"fail","status":"pass","score":1,"reason":"r","evidence":"e"}\')',
            "out of range": 'print(\'{"status":"pass","score":2,"reason":"r","evidence":"e"}\')',
            "non-finite": 'print(\'{"status":"pass","score":NaN,"reason":"r","evidence":"e"}\')',
            "invalid UTF-8": ("import sys\n"
                              'sys.stdout.buffer.write(b\'{"status":"pass","score":1,"reason":"\\xff","evidence":"e"}\')'),
            "multiple": 'print("{} {}")',
            "runtime": 'raise RuntimeError("fixture failure")',
            "output limit": (f'import time; print("x" * {delivery_checks.MAX_OUTPUT + 1}, flush=True); '
                             'time.sleep(30)'),
        }
        # When executing through Docker, then each technical error produces no score.
        for name, script in programs.items():
            with self.subTest(name=name):
                result = self.run_grader(script=script)
                self.assertEqual("error", result["status"], result)
                self.assertIsNone(result["score"])
                if name == "output limit":
                    self.assertIn("exceeded", result["reason"])
                if name == "invalid UTF-8":
                    self.assertIn("UTF-8", result["reason"])

    def test_deadline_terminates_the_plugin_and_the_next_grade_can_run(self):
        # Given a real container and a short test deadline.
        with patch.object(delivery_checks, "TIMEOUT", 3):
            # When the grader never returns, then cleanup leaves the next invocation usable.
            result = self.run_grader(script="import time\ntime.sleep(30)\n")
        self.assertEqual("error", result["status"], result)
        self.assertIn("timed out", result["reason"])
        self.assertIsNone(result["score"])
        self.assertEqual("pass", self.run_grader(script=EXAMPLE_PLUGIN)["status"])
