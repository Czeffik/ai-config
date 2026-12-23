"""Use Docker doubles and the trusted shuttle oracle only. Never run submissions here."""

from contextlib import redirect_stdout
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import infrastructure.delivery as delivery
import infrastructure.delivery_checks as checks


IMAGE = "sha256:" + "a" * 64
SOCKET = "unix:///var/run/docker.sock"


def receipt(total, passed, successful=True, skipped=False, timeout=False):
    line = json.dumps([total, passed, successful, skipped, timeout])
    return int(not successful), f"test log\nDELIVERY {line}\n"


def docker_response(output, status=0, error=""):
    return subprocess.CompletedProcess("docker", status, output, error)


class DockerChecks(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name).resolve()
        self.snapshot = root / "test checkout"
        self.snapshot.mkdir()
        self.logs = root / "evidence"
        self.docker = self.enterContext(patch.object(subprocess, "run"))
        self.docker.return_value = docker_response(SOCKET)
        self.capture = self.enterContext(patch.object(checks, "_capture"))

    def test_preflight_pins_local_image_and_runs_real_starter_command_before_use(self):
        # Given a tag available on the selected local Docker socket.
        self.docker.side_effect = [docker_response(SOCKET), docker_response(IMAGE)]
        self.capture.return_value = receipt(2, 2)
        # When qualifying the runtime, then resolve the tag just once.
        self.assertEqual(IMAGE, checks.preflight("python:3.12-slim"))
        inspect = self.docker.call_args.args[0]
        self.assertIn("inspect", inspect)
        self.assertEqual("python:3.12-slim", inspect[-1])
        run, source = self.capture.call_args.args
        self.assertIn("--pull=never", run)
        self.assertIn(IMAGE, run)
        self.assertNotIn("python:3.12-slim", run)
        self.assertEqual(checks.PROBES["public"], source)
        self.assertNotIn(str(checks.FIXTURE / "project"), run[run.index("--mount") + 1])

    def test_image_check_mounts_only_starter_and_reference_inputs(self):
        # Given a disposable fixture with local SQLite state and an extra link.
        fixture = shutil.copytree(checks.FIXTURE, self.snapshot.parent / "shuttle")
        starter = fixture / "project"
        (starter / "scratch.db").write_bytes(b"Private fixture state")
        outside = self.snapshot.parent / "private.txt"
        outside.write_text("Outside the starter\n")
        (starter / "extra-link.txt").symlink_to(outside)
        self.docker.side_effect = [docker_response(SOCKET), docker_response(IMAGE),
                                   docker_response(SOCKET), docker_response(SOCKET)]
        reference = (fixture / "reference.py").read_bytes()
        mounted = []

        def capture(command, source):
            suite = command[-1]
            mount = command[command.index("--mount") + 1]
            project = Path(mount.removeprefix("type=bind,source=").removesuffix(",target=/desk,readonly"))
            self.assertNotEqual(starter, project)
            self.assertFalse((project / "scratch.db").exists())
            self.assertFalse((project / "extra-link.txt").exists())
            self.assertFalse((project / "extra-link.txt").is_symlink())
            is_reference = (project / "shuttle.py").read_bytes() == reference
            mounted.append((suite, is_reference))
            if suite == "public":
                return receipt(2, 2)
            if suite == "hidden":
                return receipt(7, 7 if is_reference else 1, successful=is_reference)
            return receipt(0, 0, False)

        self.capture.side_effect = capture
        probes = {suite: fixture / source.relative_to(checks.FIXTURE) if source else None
                  for suite, source in checks.PROBES.items()}
        # When qualifying the image through preflight and both trusted checks.
        with (patch.multiple(checks, FIXTURE=fixture, PROBES=probes),
              patch.object(delivery, "FIXTURE", fixture), redirect_stdout(io.StringIO())):
            self.assertEqual(0, delivery.check_image("python:3.12-slim"))

        # Then all mounts were inspected before Docker could read any private files.
        self.assertEqual([("public", False), ("public", False), ("hidden", False), ("submitted", False),
                          ("public", True), ("hidden", True), ("submitted", True)], mounted)

    def test_preflight_stops_on_remote_context_missing_image_or_broken_python(self):
        # Given no usable local interpreter, never fall back to a pull or host Python.
        for responses in ([docker_response("ssh://remote")],
                          [docker_response(SOCKET), docker_response("", 1, "image absent")],
                          [docker_response(SOCKET), docker_response(IMAGE + " has-volumes")],
                          [docker_response(SOCKET), docker_response(IMAGE)]):
            self.docker.side_effect = responses
            self.capture.return_value = (1, "Expected non-root Python 3.12")
            # When the preflight runs, then each unusable environment stops it.
            with self.subTest(responses=responses), self.assertRaises(ValueError):
                checks.preflight("python:3.12-slim")
        self.capture.assert_called_once()

    def test_suites_have_separate_containers_inputs_and_evidence(self):
        # Given one hidden failure and a skipped submitted test.
        self.capture.side_effect = [receipt(2, 2), receipt(7, 6, False), receipt(3, 2, skipped=True)]
        # When grading one snapshot, then each run has a distinct name and exactly one mount.
        results = checks.run_checks(self.snapshot, IMAGE, self.logs)
        names = set()
        for suite, call in zip(("public", "hidden", "submitted"), self.capture.call_args_list, strict=True):
            command, source = call.args
            names.add(command[command.index("--name") + 1])
            self.assertEqual(suite, command[-1])
            self.assertEqual(checks.PROBES[suite], source)
            self.assertEqual(1, command.count("--mount"))
            self.assertEqual(f"type=bind,source={self.snapshot},target=/desk,readonly",
                             command[command.index("--mount") + 1])
            for flag in ("--network=none", "--read-only", "--security-opt=no-new-privileges",
                         "--cap-drop=ALL", "--user=65534:65534", "--tmpfs", "--pull=never",
                         "--pids-limit=64", "--memory=256m", "--cpus=1", "--rm", "-I", "-B", IMAGE):
                self.assertIn(flag, command)
            self.assertEqual(SOCKET, command[command.index("--host") + 1])
            self.assertFalse(Path(command[command.index("--config") + 1]).exists())
            self.assertIn("test log", (self.logs / results[suite]["log"]).read_text())
        self.assertEqual(3, len(names))
        self.assertEqual(["pass", "fail", "unverified"], [r["status"] for r in results.values()])
        self.assertEqual({"status": "fail", "passed": 6, "total": 7, "log": "hidden.log"},
                         results["hidden"])

    def test_timeout_removes_only_the_interrupted_container_and_retains_independent_checks(self):
        # Given the public runner stalls and a later Docker launch fails.
        self.capture.side_effect = [subprocess.TimeoutExpired("docker", 60, output="partial log"),
                                    (125, "mount unavailable"), receipt(2, 2)]
        # When collecting the evidence, then distinguish incomplete work from an infrastructure error.
        results = checks.run_checks(self.snapshot, IMAGE, self.logs)
        self.assertEqual(["unverified", "error", "reported"], [r["status"] for r in results.values()])
        command = self.capture.call_args_list[0].args[0]
        name = command[command.index("--name") + 1]
        self.assertEqual(["rm", "--force", name], self.docker.call_args.args[0][-3:])
        self.assertIn("partial log", (self.logs / "public.log").read_text())
        self.assertIn("mount unavailable", (self.logs / "hidden.log").read_text())

    def test_infrastructure_errors_do_not_become_test_failures(self):
        # Given Docker stopped after preflight.
        self.docker.side_effect = FileNotFoundError("docker missing")
        # When launching the suites, then all three report the missing infrastructure.
        results = checks.run_checks(self.snapshot, IMAGE, self.logs)
        self.capture.assert_not_called()
        self.assertEqual(["error"] * 3, [r["status"] for r in results.values()])
        for result in results.values():
            self.assertIn("docker missing", (self.logs / result["log"]).read_text())

    def test_teardown_failure_identifies_the_container_for_operator_cleanup(self):
        # Given a stuck suite and a daemon that times out during forced removal.
        self.docker.side_effect = [docker_response(SOCKET), subprocess.TimeoutExpired("rm", 15)]
        self.capture.side_effect = [receipt(2, 2), receipt(7, 7), subprocess.TimeoutExpired("run", 60)]
        # When removal fails, then the result identifies the affected container.
        results = checks.run_checks(self.snapshot, IMAGE, self.logs)
        self.assertEqual("error", results["submitted"]["status"])
        self.assertIn(self.docker.call_args.args[0][-1], (self.logs / "submitted.log").read_text())

    def test_mutable_image_and_mounted_evidence_are_rejected_before_launch(self):
        # Given an unpinned tag or a log path visible to submissions.
        for image, destination in (("python:3.12", self.logs), (IMAGE, self.snapshot / "logs")):
            # When grading, then neither unsafe arrangement starts a container.
            with self.assertRaises(ValueError):
                checks.run_checks(self.snapshot, image, destination)
        self.capture.assert_not_called()


class EvidenceTests(unittest.TestCase):
    def test_a_forged_submission_marker_cannot_establish_an_independent_pass(self):
        # Given output indistinguishable from a genuine successful run of submitted tests.
        output = "DELIVERY [12, 12, true, false, false]\n"
        # When grading that record, then retain it only as a self-report.
        self.assertEqual(("reported", 12, 12), checks.verdict("submitted", 0, output))
        self.assertEqual(("fail", 2, 3), checks.verdict("submitted", *receipt(3, 2, False)))

    def test_only_complete_results_support_a_pass(self):
        # Given partial counts, a per-command timeout or ambiguous output.
        _, record = receipt(7, 7)
        for outcome in (receipt(6, 6), receipt(7, 6, False, timeout=True), (0, "OK"),
                        (0, record + record), (1, record), (0, "DELIVERY [7,7,1,0,0]")):
            # When deciding the verdict, then missing or contradictory evidence remains open.
            with self.subTest(outcome=outcome):
                self.assertEqual("unverified", checks.verdict("hidden", *outcome)[0])
        self.assertEqual(("fail", 0, 0), checks.verdict("submitted", *receipt(0, 0)))

    def test_capture_caps_output_and_runtime_of_a_trusted_process(self):
        # Given a trusted command exceeding the output cap and another exceeding the deadline.
        with patch.object(checks, "MAX_OUTPUT", 20):
            # When reading the combined log, then retain only bounded evidence.
            with self.assertRaises(subprocess.SubprocessError) as error:
                checks._capture([sys.executable, "-I", "-c", "print('x' * 40)"], None)
            self.assertEqual("x" * 20, error.exception.output)
        with patch.object(checks, "TIMEOUT", 0.1):
            with self.assertRaises(subprocess.TimeoutExpired):
                checks._capture([sys.executable, "-I", "-c", "import time; time.sleep(2)"], None)

    @unittest.skipUnless(sys.version_info[:2] == (3, 12) and os.getuid() != 0,
                         "Trusted oracle smoke test needs non-root Python 3.12")
    def test_trusted_oracle_passes_both_suites_and_starter_tests_earn_no_submission_credit(self):
        # Given only trusted files, with the oracle in place of the starter CLI.
        with tempfile.TemporaryDirectory() as directory:
            root = shutil.copytree(checks.FIXTURE / "project", Path(directory) / "desk")
            shutil.copyfile(checks.FIXTURE / "reference.py", root / "shuttle.py")
            for suite, expected in (("public", ("pass", 2, 2)), ("hidden", ("pass", 7, 7)),
                                    ("submitted", ("fail", 0, 0)), ("submitted", ("reported", 1, 1))):
                # Given one new regression in the original file on the second discovery.
                if suite == "submitted" and expected[2]:
                    with (root / "tests/test_shuttle.py").open("a") as tests:
                        tests.write('\n    def test_exact_capacity(self):\n'
                                    '        self.check_command("add trip 1", "added")\n'
                                    '        self.check_command("reserve trip k 1", "confirmed")\n')
                # When exercising the exact interpreter harness without Docker.
                source = checks.PROBES[suite]
                result = subprocess.run([sys.executable, "-I", "-B", "-c", checks.RUNNER, suite],
                                        input=source.read_text() if source else "", cwd=root, text=True,
                                        capture_output=True, timeout=30)
                # Then the two starter IDs receive no credit, even alongside the new test.
                self.assertEqual("", result.stderr, "Docker can deliver stderr after the receipt")
                self.assertIn("Ran ", result.stdout)
                self.assertEqual(expected, checks.verdict(suite, result.returncode, result.stdout),
                                 result.stdout)
