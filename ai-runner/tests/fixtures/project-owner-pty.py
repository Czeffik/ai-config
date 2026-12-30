"""Relay the owner fixture's terminal prompts and typed response through a real PTY."""

import errno
import os
import pty
import select
import signal
import sys
import time


def run():
    probe = sys.argv[1:] == ["--probe"]
    child, terminal = pty.fork()
    if child == 0:
        if probe:
            try:
                os.close(os.open("/dev/tty", os.O_RDWR))
            except OSError:
                os._exit(1)
            os._exit(0)
        executable, request, response = sys.argv[1:]
        os.dup2(os.open(request, os.O_RDONLY), 0)
        os.dup2(os.open(response, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 1)
        os.execv(executable, [executable, "--owner"])
    if probe:
        _, status = os.waitpid(child, 0)
        os.close(terminal)
        return os.waitstatus_to_exitcode(status)
    try:
        relay(terminal)
    finally:
        os.close(terminal)
        _, status = os.waitpid(child, 0)
    return os.waitstatus_to_exitcode(status)


def relay(terminal):
    watched = [0, terminal]
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        ready, _, _ = select.select(watched, [], [], max(0, deadline - time.monotonic()))
        for source in ready:
            try:
                chunk = os.read(source, 4096)
            except OSError as error:
                if source == terminal and error.errno == errno.EIO:
                    return
                raise
            if not chunk:
                if source == terminal:
                    return
                watched.remove(source)
            else:
                os.write(terminal if source == 0 else 1, chunk)


def terminate(_number, _frame):
    raise SystemExit(1)


signal.signal(signal.SIGTERM, terminate)
sys.exit(run())
