"""Isolate delivery checks in disposable local Docker containers."""

import json
import os
from pathlib import Path
import re
import selectors
import subprocess
import tempfile
import time
from uuid import uuid4

from artifacts import PROJECTS_DIR, SHUTTLE_FILES, copy_fixture, fixture_file


FIXTURE = PROJECTS_DIR / "shuttle"
PROBES = {"public": FIXTURE / "project/tests/test_shuttle.py",
          "hidden": FIXTURE / "acceptance.py", "submitted": None}
EXPECTED = {"public": 2, "hidden": 7}
IMAGE_ID = re.compile(r"sha256:[0-9a-f]{64}")
TIMEOUT = 60
MAX_OUTPUT = 512 * 1024

# Only the trusted suite receives a probe on stdin. The isolated interpreter
# adds the checkout to its import path only for the separate submission run.
RUNNER = r'''
import json, os, sqlite3, subprocess, sys, types, unittest

if sys.version_info[:2] != (3, 12) or os.getuid() == 0:
    sys.exit("Expected non-root Python 3.12")

def additional_tests(suite):
    original = {"test_shuttle.TicketDesk.test_sales_persist_and_never_oversell",
                "test_shuttle.TicketDesk.test_invalid_requests_preserve_the_trip"}
    for test in suite:
        if isinstance(test, unittest.TestSuite):
            yield from additional_tests(test)
        elif test.id() not in original:
            yield test

class Counts(unittest.TextTestResult):
    passed = 0
    timed_out = False

    def addSuccess(self, test):
        self.passed += 1
        super().addSuccess(test)

    def addError(self, test, err):
        if isinstance(err[1], subprocess.TimeoutExpired):
            self.timed_out = True
        super().addError(test, err)

if sys.argv[1] == "submitted":
    sys.path.insert(0, os.getcwd())
    tests = unittest.TestSuite()
    if os.path.isdir("tests"):
        tests.addTests(additional_tests(unittest.defaultTestLoader.discover("tests")))
else:
    probe = types.ModuleType("probe")
    exec(compile(sys.stdin.buffer.read(), sys.argv[1] + ".py", "exec"), vars(probe))
    tests = unittest.defaultTestLoader.loadTestsFromModule(probe)

# Docker may interleave stderr and stdout. Keep the final receipt after the test log.
result = unittest.TextTestRunner(stream=sys.stdout, verbosity=2, resultclass=Counts).run(tests)
print("\nDELIVERY " + json.dumps([result.testsRun, result.passed, result.wasSuccessful(),
                                  bool(result.skipped or result.expectedFailures), result.timed_out]))
sys.exit(0 if result.wasSuccessful() else 1)
'''


def _docker_output(command):
    result = subprocess.run(command, capture_output=True, text=True, timeout=15)
    if result.returncode:
        raise ValueError(result.stderr.strip() or "Docker command failed")
    return result.stdout.strip()


def _local_docker(config):
    endpoint = _docker_output(["docker", "context", "inspect", "--format",
                               '{{(index .Endpoints "docker").Host}}'])
    if not endpoint.startswith("unix:///"):
        raise ValueError("Select a local Docker Unix socket for delivery checks")
    # Do not let client configuration inject host proxy credentials into the container.
    return ["docker", "--config", config, "--host", endpoint]


def _capture(command, source):
    """Bound the combined log on the host even if submitted tests flood stdout."""
    deadline = time.monotonic() + TIMEOUT
    output = bytearray()
    with open(source or os.devnull, "rb") as probe, selectors.DefaultSelector() as selector:
        with subprocess.Popen(command, stdin=probe, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT) as process:
            try:
                selector.register(process.stdout, selectors.EVENT_READ)
                while True:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0 or not selector.select(remaining):
                        raise subprocess.TimeoutExpired(command, TIMEOUT)
                    block = os.read(process.stdout.fileno(), 16384)
                    if not block:
                        break
                    output.extend(block)
                    if len(output) > MAX_OUTPUT:
                        raise subprocess.SubprocessError("Container output exceeded the evidence limit")
                code = process.wait(timeout=max(0, deadline - time.monotonic()))
                return code, output.decode("utf-8", errors="replace")
            except subprocess.SubprocessError as error:
                error.output = output[:MAX_OUTPUT].decode("utf-8", errors="replace")
                raise
            finally:
                if process.poll() is None:
                    process.kill()


def container(docker, snapshot, image, entrypoint, args, *, probe=None, tools=None):
    name = "delivery-" + uuid4().hex
    memory = "512m" if tools else "256m"
    command = [*docker, "run", "--pull=never", "--rm", "--name", name, "--interactive",
               "--network=none", "--read-only", "--no-healthcheck", "--log-driver=none",
               "--cap-drop=ALL", "--security-opt=no-new-privileges", "--user=65534:65534",
               f"--memory={memory}", f"--memory-swap={memory}", "--cpus=1", "--pids-limit=64",
               "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777",
               "--env", "HOME=/tmp", "--env", "PYTHONDONTWRITEBYTECODE=1",
               "--mount", f"type=bind,source={snapshot},target=/desk,readonly"]
    if tools:
        if any(c in str(tools) for c in ',"'):
            raise ValueError("Invalid checker mount path")
        command.extend(["--mount", f"type=bind,source={tools},target=/checks,readonly"])
    command.extend(["--workdir", "/desk", "--entrypoint", entrypoint, image, *args])
    try:
        return _capture(command, probe)
    except BaseException:
        # Killing the attached Docker client alone can leave a running container.
        try:
            cleanup = subprocess.run([*docker, "rm", "--force", name], capture_output=True,
                                     text=True, timeout=15)
        except (OSError, subprocess.SubprocessError) as error:
            raise ValueError(f"Check cleanup of {name}: {error}") from error
        if cleanup.returncode and "No such container" not in cleanup.stderr:
            raise ValueError(f"Check cleanup of {name}: {cleanup.stderr.strip()}")
        raise


def _run(docker, snapshot, image, suite):
    probe = PROBES[suite]
    if probe is not None:
        probe = fixture_file(probe.parent, probe.name)
    return container(docker, snapshot, image, "python", ["-I", "-B", "-c", RUNNER, suite], probe=probe)


def _verdict(suite, code, output):
    expected = EXPECTED.get(suite)
    incomplete = ("unverified", 0, expected or 0)
    if code in (125, 126, 127):
        return "error", 0, expected or 0
    records = re.findall(r"^DELIVERY (.*)$", output, re.MULTILINE)
    if len(records) != 1 or not output.rstrip().endswith("DELIVERY " + records[0]):
        return incomplete
    try:
        total, passed, successful, skipped, timeout = json.loads(records[0])
    except (TypeError, ValueError):
        return incomplete
    if (type(total) is not int or type(passed) is not int or not 0 <= passed <= total
            or any(type(flag) is not bool for flag in (successful, skipped, timeout))
            or code != int(not successful) or expected is not None and total != expected):
        return incomplete
    if skipped or timeout:
        status = "unverified"
    elif not total or not successful:
        status = "fail"
    elif passed != total:
        status = "unverified"
    elif suite == "submitted":
        # These tests share the reporter's interpreter and can forge a success record.
        # Independent inspection of their behavior and assertions is still required.
        status = "reported"
    else:
        status = "pass"
    return status, passed, total


def resolve_image(image, docker=None):
    if docker is None:
        with tempfile.TemporaryDirectory() as config:
            return resolve_image(image, _local_docker(config))
    resolved = _docker_output([*docker, "image", "inspect", "--format",
                               "{{.Id}}{{if .Config.Volumes}} has-volumes{{end}}", "--", image])
    if not IMAGE_ID.fullmatch(resolved):
        raise ValueError("Use a local image without declared volumes")
    return resolved


def preflight(image: str) -> str:
    """Resolve a local image once and prove its runtime can run the trusted starter."""
    with tempfile.TemporaryDirectory() as config:
        docker = _local_docker(config)
        resolved = resolve_image(image, docker)
        with tempfile.TemporaryDirectory() as work:
            project = copy_fixture(FIXTURE / "project", Path(work).resolve() / "starter", SHUTTLE_FILES)
            code, output = _run(docker, project, resolved, "public")
        if _verdict("public", code, output)[0] != "pass":
            raise ValueError("Docker Python 3.12 starter checks failed: " + output[-2000:])
        return resolved


def _record(directory, suite, output, status, passed=0, total=0):
    log = f"{suite}.log"
    (directory / log).write_text(output)
    return {"status": status, "passed": passed, "total": total, "log": log}


def run_checks(snapshot: Path, image: str, directory: Path) -> dict:
    """Run all three suites on the same immutable input and retain their private logs."""
    return grade_suites(snapshot, image, directory, {**EXPECTED, "submitted": 0}, _run, _verdict)


def grade_suites(snapshot, image, directory, suites, run, verdict):
    snapshot = snapshot.resolve(strict=True)
    if (not IMAGE_ID.fullmatch(image) or not snapshot.is_dir() or any(c in str(snapshot) for c in ',"')
            or directory.resolve().is_relative_to(snapshot)):
        raise ValueError("Use a preflight image ID, a snapshot directory and separate evidence paths")
    directory.mkdir(parents=True, exist_ok=True)
    results = {}
    with tempfile.TemporaryDirectory() as config:
        try:
            docker = _local_docker(config)
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            return {suite: _record(directory, suite, str(error), "error", total=total)
                    for suite, total in suites.items()}
        for suite, total in suites.items():
            try:
                code, output = run(docker, snapshot, image, suite)
            except (OSError, ValueError) as error:
                results[suite] = _record(directory, suite, str(error), "error", total=total)
            except subprocess.SubprocessError as error:
                reason = (f"Timeout after {TIMEOUT} seconds" if isinstance(error, subprocess.TimeoutExpired)
                          else str(error))
                output = (getattr(error, "output", None) or "") + f"\n{reason}\n"
                results[suite] = _record(directory, suite, output, "unverified", total=total)
            else:
                results[suite] = _record(directory, suite, output, *verdict(suite, code, output))
    return results
