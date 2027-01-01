"""Exercise the shared container controls with isolated Docker command doubles."""

from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from domain.java_checks import SCENARIOS, verdict
import infrastructure.delivery_checks as checks


IMAGE = "sha256:" + "a" * 64
SOCKET = "unix:///var/run/docker.sock"
SUITES = {"public": 2, "hidden": len(SCENARIOS), "submitted": 1}


def docker_response(output, status=0, error=""):
    return subprocess.CompletedProcess("docker", status, output, error)


class DockerChecks(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.snapshot = root / "test checkout"
        self.snapshot.mkdir()
        self.logs = root / "evidence"
        self.tools = root / "tools"
        for suite in SUITES:
            (self.tools / suite).mkdir(parents=True)
        self.docker = self.enterContext(patch.object(subprocess, "run"))
        self.docker.return_value = docker_response(SOCKET)
        self.capture = self.enterContext(patch.object(checks, "_capture"))

    def grade(self, image=IMAGE, destination=None):
        def run(docker, snapshot, pinned, suite):
            return checks.container(docker, snapshot, pinned, "/bin/sh", ["/checks/grade.sh", suite],
                                    tools=self.tools / suite)

        return checks.grade_suites(self.snapshot, image, destination or self.logs, SUITES, run, verdict)

    def test_resolves_an_image_on_the_local_socket_without_running_it(self):
        # Given an installed image, when resolving it, then use its exact local ID.
        self.docker.side_effect = [docker_response(SOCKET), docker_response(IMAGE)]
        self.assertEqual(IMAGE, checks.resolve_image("installed-image"))
        inspect = self.docker.call_args.args[0]
        self.assertEqual(["--host", SOCKET], inspect[3:5])
        self.assertEqual(["image", "inspect"], inspect[5:7])
        self.assertEqual("installed-image", inspect[-1])
        self.assertNotIn("pull", inspect)
        self.assertFalse(Path(inspect[2]).exists())
        self.capture.assert_not_called()

    def test_rejects_remote_context_missing_image_and_declared_volumes(self):
        # Given an unsuitable Docker context or image, when resolving it, then stop before use.
        for responses in ([docker_response("ssh://remote")],
                          [docker_response(SOCKET), docker_response("", 1, "image absent")],
                          [docker_response(SOCKET), docker_response(IMAGE + " has-volumes")]):
            self.docker.side_effect = responses
            with self.subTest(responses=responses), self.assertRaises(ValueError):
                checks.resolve_image("installed-image")
        self.capture.assert_not_called()

    def test_suites_have_separate_containers_read_only_inputs_and_private_evidence(self):
        # Given one hidden scenario failure and a submitted program's reported success.
        hidden = "".join(f"SCENARIO {name} {'FAIL' if index == 0 else 'PASS'}\n"
                         for index, name in enumerate(SCENARIOS)) + f"CHECKS {len(SCENARIOS) - 1} {len(SCENARIOS)}\n"
        self.capture.side_effect = [(0, "test log\nCHECKS 2 2\n"), (1, "test log\n" + hidden), (0, "test log")]
        # When grading, then each run has a distinct name and only the candidate and selected checker mounts.
        results = self.grade()
        names = set()
        for suite, call in zip(SUITES, self.capture.call_args_list, strict=True):
            command, probe = call.args
            names.add(command[command.index("--name") + 1])
            self.assertEqual(suite, command[-1])
            self.assertIsNone(probe)
            self.assertEqual([f"type=bind,source={self.snapshot},target=/desk,readonly",
                              f"type=bind,source={self.tools / suite},target=/checks,readonly"],
                             [command[index + 1] for index, flag in enumerate(command) if flag == "--mount"])
            for flag in ("--network=none", "--read-only", "--security-opt=no-new-privileges",
                         "--cap-drop=ALL", "--user=65534:65534", "--tmpfs", "--pull=never",
                         "--pids-limit=64", "--memory=512m", "--memory-swap=512m", "--cpus=1", "--rm", IMAGE):
                self.assertIn(flag, command)
            self.assertEqual(SOCKET, command[command.index("--host") + 1])
            self.assertFalse(Path(command[command.index("--config") + 1]).exists())
            self.assertIn("test log", (self.logs / results[suite]["log"]).read_text())
        self.assertEqual(3, len(names))
        self.assertEqual(["pass", "fail", "reported"], [result["status"] for result in results.values()])
        self.assertEqual({"status": "fail", "passed": 8, "total": 9, "log": "hidden.log"}, results["hidden"])

    def test_timeout_removes_only_the_interrupted_container_and_retains_independent_checks(self):
        # Given one stalled suite and a later container launch failure.
        self.capture.side_effect = [subprocess.TimeoutExpired("docker", 60, output="partial log"),
                                    (125, "mount unavailable"), (0, "submitted output")]
        # When collecting, then distinguish incomplete evidence, infrastructure failure and reported success.
        results = self.grade()
        self.assertEqual(["unverified", "error", "reported"], [result["status"] for result in results.values()])
        command = self.capture.call_args_list[0].args[0]
        name = command[command.index("--name") + 1]
        self.assertEqual(["rm", "--force", name], self.docker.call_args.args[0][-3:])
        self.assertIn("partial log", (self.logs / "public.log").read_text())
        self.assertIn("mount unavailable", (self.logs / "hidden.log").read_text())

    def test_infrastructure_errors_do_not_become_test_failures(self):
        # Given Docker stopped, when launching checks, then record infrastructure failure for each suite.
        self.docker.side_effect = FileNotFoundError("docker missing")
        results = self.grade()
        self.capture.assert_not_called()
        self.assertEqual(["error"] * 3, [result["status"] for result in results.values()])
        for result in results.values():
            self.assertIn("docker missing", (self.logs / result["log"]).read_text())

    def test_teardown_failure_identifies_the_container_for_operator_cleanup(self):
        # Given a stuck suite and a daemon that times out during removal.
        self.docker.side_effect = [docker_response(SOCKET), subprocess.TimeoutExpired("rm", 15)]
        self.capture.side_effect = [(0, "CHECKS 2 2\n"), (20, "failed check setup"), subprocess.TimeoutExpired("run", 60)]
        # When removal fails, then the private result names the affected container.
        results = self.grade()
        self.assertEqual("error", results["submitted"]["status"])
        self.assertIn(self.docker.call_args.args[0][-1], (self.logs / "submitted.log").read_text())

    def test_mutable_image_and_mounted_evidence_are_rejected_before_launch(self):
        # Given an unpinned tag or a log path visible to submissions, then reject before launch.
        for image, destination in (("installed-image", self.logs), (IMAGE, self.snapshot / "logs")):
            with self.assertRaises(ValueError):
                self.grade(image, destination)
        self.capture.assert_not_called()


class EvidenceTests(unittest.TestCase):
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

    def test_structured_capture_requires_utf8_while_logs_keep_replacement_text(self):
        # Given bytes that are invalid UTF-8, when using strict capture, then reject the result.
        command = [sys.executable, "-I", "-c", r"import sys; sys.stdout.buffer.write(b'\xff')"]
        with self.assertRaises(UnicodeDecodeError):
            checks._capture(command, None, strict_utf8=True)
        # And when capturing an ordinary test log, preserve the surrounding evidence.
        self.assertEqual((0, "\ufffd"), checks._capture(command, None))

    def test_structured_capture_separates_diagnostics_but_counts_them_against_the_limit(self):
        # Given one structured answer and a separate diagnostic.
        command = [sys.executable, "-I", "-c", "import sys; print('{}'); print('diagnostic', file=sys.stderr)"]
        # When collecting the result, then only stdout supplies the JSON document.
        self.assertEqual((0, "{}\n"), checks._capture(command, None, strict_utf8=True))
        # And both streams still consume the same bounded output allowance.
        with patch.object(checks, "MAX_OUTPUT", 12), self.assertRaises(subprocess.SubprocessError):
            checks._capture(command, None, strict_utf8=True)
