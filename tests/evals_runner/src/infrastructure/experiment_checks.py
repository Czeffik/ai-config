"""Bridge standalone Wallet participants to fixed checks outside their sandbox."""

from contextlib import contextmanager
from itertools import islice
import math
import os
from pathlib import Path
import re
import shlex
import stat
import subprocess
import sys
import tempfile
import threading
import time

from infrastructure.delivery_checks import IMAGE_ID, MAX_OUTPUT, TIMEOUT
from infrastructure.wallet_check import SUITES


REQUEST = re.compile(r"(public|submitted)\.([1-9][0-9]{0,9})\.request")
CHECKER = Path(__file__).with_name("wallet_check.py")
POLL = 0.1
CLEANUP_SECONDS = 16


def _write_client(bridge, seconds):
    interval_count = math.ceil(min(seconds, TIMEOUT + CLEANUP_SECONDS) / POLL)
    script = r'''#!/bin/sh
set -eu
case "$#:${1-}" in
    1:public|1:submitted) suite=$1 ;;
    *) echo "Use public or submitted." >&2; exit 2 ;;
esac
base=BRIDGE/$suite.$$
request=$base.request
response=$base.result
trap '/bin/rm -f "$request" "$response"' EXIT
(set -C; : > "$request")
remaining=COUNT
while [ ! -f "$response" ] && [ "$remaining" -gt 0 ]; do
    /bin/sleep 0.1
    remaining=$((remaining - 1))
done
if [ ! -f "$response" ]; then
    echo "Wallet check did not return before the deadline." >&2
    exit 124
fi
{
    IFS= read -r status
    /bin/cat
} < "$response"
exit "$status"
'''
    path = bridge / "check"
    path.write_text(script.replace("COUNT", str(interval_count)).replace("BRIDGE", shlex.quote(str(bridge))),
                    encoding="utf-8")
    return path


def _accept(bridge_fd, name):
    try:
        info = os.stat(name, dir_fd=bridge_fd, follow_symlinks=False)
        os.unlink(name, dir_fd=bridge_fd)
    except (FileNotFoundError, IsADirectoryError):
        return False
    return stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size == 0


def _run(project, image, suite, endpoint, deadline):
    command = [sys.executable, "-I", "-B", str(CHECKER), "--bridge", str(project), image, suite, endpoint,
               str(deadline)]
    env = {"PATH": os.environ.get("PATH", os.defpath)}
    remaining = max(0, deadline - time.monotonic())
    if not remaining:
        return 124, b"Wallet check deadline expired.\n"
    try:
        result = subprocess.run(command, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, timeout=remaining + CLEANUP_SECONDS)
    except (OSError, subprocess.SubprocessError):
        return 124, b"Wallet check did not return a bounded result.\n"
    if not result.stdout:
        return 1, b"Wallet check unavailable. Confirm the Java tree contains only ordinary source files.\n"
    code = result.returncode if 0 <= result.returncode <= 125 else 1
    return code, result.stdout[:MAX_OUTPUT]


def _serve(bridge_fd, receipts, project, image, endpoint, deadline, stopped):
    while not stopped.is_set() and time.monotonic() < deadline:
        with os.scandir(bridge_fd) as entries:
            requests = [(entry.name, REQUEST.fullmatch(entry.name)) for entry in islice(entries, 256)]
        for name, request in requests:
            if stopped.is_set() or time.monotonic() >= deadline:
                return
            if request is None or not _accept(bridge_fd, name):
                continue
            suite, identity = request.groups()
            code, output = _run(project, image, suite, endpoint, deadline)
            receipt = receipts / "result"
            receipt.write_bytes(f"{code}\n".encode() + output)
            # Publish from a private file into the pinned directory, without opening participant paths for writing.
            try:
                os.replace(receipt, f"{suite}.{identity}.result", dst_dir_fd=bridge_fd)
            except IsADirectoryError:
                # A participant can abandon or replace its own receipt slot.
                pass
        stopped.wait(POLL)


@contextmanager
def participant_checks(project: Path, scratch: Path, image: str, endpoint: str, deadline: float):
    """Offer public and submitted Wallet checks without granting Docker access to the participant."""
    if not IMAGE_ID.fullmatch(image) or not endpoint.startswith("unix:///"):
        raise ValueError("Expected a pinned image and local Docker")
    scratch = scratch.resolve(strict=True)
    bridge = scratch / "wallet-checks"
    bridge.mkdir(mode=0o700)
    client = _write_client(bridge, max(0, deadline - time.monotonic()))
    executable = f"/bin/sh {shlex.quote(str(client))}"
    stopped = threading.Event()
    with tempfile.TemporaryDirectory(prefix=".wallet-check-results-", dir=scratch.parent) as temp:
        bridge_fd = os.open(bridge, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        worker = threading.Thread(target=_serve, args=(bridge_fd, Path(temp), project, image, endpoint, deadline,
                                                        stopped))
        worker.start()
        try:
            yield ("Run the fixed Wallet checks from the current worktree with these commands.\n"
                   f"`{executable} public` runs {SUITES['public']}.\n"
                   f"`{executable} submitted` runs {SUITES['submitted']}.")
        finally:
            stopped.set()
            worker.join()
            os.close(bridge_fd)
