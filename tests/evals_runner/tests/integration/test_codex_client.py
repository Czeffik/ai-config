"""Verify the owned Codex subprocess and its temporary home shut down together."""

import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from infrastructure.codex_client import isolated_home, run_client


class CodexProcess(unittest.TestCase):
    def test_timeout_stops_the_owned_process_and_removes_its_home(self):
        # Given a local CLI process that reads its input but cannot complete before the deadline.
        client = [
            sys.executable, "-I", "-B", "-c",
            "import os, signal, sys\n"
            "assert sys.stdin.read() == 'task'\n"
            "print(os.getpid(), flush=True)\n"
            "signal.pause()\n",
        ]
        with tempfile.TemporaryFile(mode="w+") as output, tempfile.TemporaryFile() as errors:
            # When the deadline expires, then the adapter stops the process before releasing its home.
            with self.assertRaises(subprocess.TimeoutExpired), isolated_home(None) as env:
                home = Path(env["HOME"])
                run_client(client, home, env, "task", output, errors, timeout=1, verify_stop=True)
            output.seek(0)
            pid = int(output.read())
            with self.assertRaises(ProcessLookupError):
                os.kill(pid, 0)
            self.assertFalse(home.exists())

    def test_normal_exit_leaving_an_owned_child_is_a_failed_stop(self):
        # Given a client that exits successfully while its child stays alive in the owned process group.
        client = [
            sys.executable, "-I", "-B", "-c",
            "import os, signal, sys\n"
            "sys.stdin.read()\n"
            "if os.fork() == 0:\n"
            "    signal.alarm(5)\n"
            "    signal.pause()\n",
        ]

        # When verifying the stop, then the remaining writer prevents a successful result.
        with isolated_home(None) as env, tempfile.TemporaryFile() as output, tempfile.TemporaryFile() as errors:
            with self.assertRaisesRegex(subprocess.SubprocessError, "Client left a process group running"):
                run_client(client, env["HOME"], env, "task", output, errors, timeout=3, verify_stop=True)
