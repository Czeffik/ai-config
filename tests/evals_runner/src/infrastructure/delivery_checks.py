"""Isolate delivery checks in disposable local Docker containers."""

import os
import re
import selectors
import subprocess
import tempfile
import time
from uuid import uuid4

IMAGE_ID = re.compile(r"sha256:[0-9a-f]{64}")
TIMEOUT = 60
MAX_OUTPUT = 512 * 1024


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


def _capture(command, source, *, strict_utf8=False):
    """Bound both streams together. Only stdout can supply a structured grader result."""
    deadline = time.monotonic() + TIMEOUT
    output = bytearray()
    received = 0
    with open(source or os.devnull, "rb") as probe, selectors.DefaultSelector() as selector:
        with subprocess.Popen(command, stdin=probe, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE if strict_utf8 else subprocess.STDOUT) as process:
            try:
                selector.register(process.stdout, selectors.EVENT_READ)
                if process.stderr:
                    selector.register(process.stderr, selectors.EVENT_READ)
                while selector.get_map():
                    remaining = deadline - time.monotonic()
                    ready = selector.select(remaining) if remaining > 0 else []
                    if not ready:
                        raise subprocess.TimeoutExpired(command, TIMEOUT)
                    for key, _ in ready:
                        block = os.read(key.fd, 16384)
                        if not block:
                            selector.unregister(key.fileobj)
                            continue
                        received += len(block)
                        if key.fileobj is process.stdout:
                            output.extend(block)
                        if received > MAX_OUTPUT:
                            raise subprocess.SubprocessError("Container output exceeded the evidence limit")
                code = process.wait(timeout=max(0, deadline - time.monotonic()))
                return code, output.decode("utf-8", errors="strict" if strict_utf8 else "replace")
            except subprocess.SubprocessError as error:
                error.output = output[:MAX_OUTPUT].decode("utf-8", errors="replace")
                raise
            finally:
                if process.poll() is None:
                    process.kill()


def container(docker, snapshot, image, entrypoint, args, *, probe=None, tools=None, strict_utf8=False):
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
        if strict_utf8:
            return _capture(command, probe, strict_utf8=True)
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


def resolve_image(image, docker=None):
    if docker is None:
        with tempfile.TemporaryDirectory() as config:
            return resolve_image(image, _local_docker(config))
    resolved = _docker_output([*docker, "image", "inspect", "--format",
                               "{{.Id}}{{if .Config.Volumes}} has-volumes{{end}}", "--", image])
    if not IMAGE_ID.fullmatch(resolved):
        raise ValueError("Use a local image without declared volumes")
    return resolved


def _record(directory, suite, output, status, passed=0, total=0):
    log = f"{suite}.log"
    (directory / log).write_text(output)
    return {"status": status, "passed": passed, "total": total, "log": log}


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
