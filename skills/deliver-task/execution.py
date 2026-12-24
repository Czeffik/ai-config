"""Run one bounded local test client and return its observed outcome.

This adapter is a local stub boundary, not a live model-client integration.
The caller is responsible for authorization and persisting a claim first.
"""

import json
import math
import os
import selectors
import signal
import subprocess
import time
from datetime import datetime, timezone


def execute_stub(*, client, card, required_inputs, working_directory, role,
                 timeout_seconds, max_output_bytes):
    """Send only the selected work to one client; unknown is never completion."""
    if (not math.isfinite(timeout_seconds) or not math.isfinite(max_output_bytes)
            or timeout_seconds <= 0 or max_output_bytes <= 0
            or not isinstance(max_output_bytes, int)):
        raise ValueError("Explicit positive time and output limits are required")
    request = json.dumps({"card": card, "required_inputs": required_inputs,
                          "working_directory": str(working_directory), "role": role}).encode()
    started = datetime.now(timezone.utc).isoformat()
    observation = {"started_at": started, "model": None, "cost": None,
                   "result": None, "outcome": "unknown", "active_sessions": None}
    try:
        with subprocess.Popen(client, cwd=working_directory, stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              start_new_session=True) as process:
            # Requests are intentionally bounded too, so a client that never reads
            # cannot hold the coordinator indefinitely.
            os.set_blocking(process.stdin.fileno(), False)
            os.set_blocking(process.stdout.fileno(), False)
            selector = selectors.DefaultSelector()
            selector.register(process.stdin, selectors.EVENT_WRITE)
            selector.register(process.stdout, selectors.EVENT_READ)
            output = bytearray()
            deadline = time.monotonic() + timeout_seconds
            try:
                while selector.get_map():
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        break
                    for key, _ in selector.select(remaining):
                        if key.fileobj is process.stdin:
                            try:
                                written = os.write(process.stdin.fileno(), request[:65536])
                                request = request[written:]
                            except BrokenPipeError:
                                request = b""
                            if not request:
                                selector.unregister(process.stdin)
                                process.stdin.close()
                        else:
                            chunk = os.read(process.stdout.fileno(), min(65536, max_output_bytes + 1 - len(output)))
                            if not chunk:
                                selector.unregister(process.stdout)
                            else:
                                output.extend(chunk)
                                if len(output) > max_output_bytes:
                                    break
                    if len(output) > max_output_bytes:
                        break
                remaining = deadline - time.monotonic()
                if selector.get_map() or remaining <= 0:
                    return observation
                try:
                    exit_code = process.wait(timeout=remaining)
                except subprocess.TimeoutExpired:
                    return observation
                if exit_code != 0:
                    return observation
                try:
                    response = json.loads(output)
                except (ValueError, UnicodeDecodeError):
                    return observation
                if not isinstance(response, dict):
                    return observation
                if response.get("outcome") not in ("diff", "review", "correction", "blocker") or not response.get("result"):
                    return observation
                observation.update(outcome=response["outcome"], result=response["result"],
                                   model=response.get("model"), cost=response.get("cost"))
                return observation
            finally:
                selector.close()
                # Also release descendants that kept a pipe open after their parent exited.
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.wait()
                # The leader has been reaped. Verify the entire process group
                # disappeared before claiming that no session remains.
                try:
                    os.killpg(process.pid, 0)
                except ProcessLookupError:
                    observation["active_sessions"] = 0
                except PermissionError:
                    pass
    except OSError:
        return observation
