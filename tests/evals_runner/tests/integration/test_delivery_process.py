import signal
import subprocess
import unittest
from unittest.mock import patch

import infrastructure.delivery as delivery


class ParticipantTimeout(unittest.TestCase):
    def test_timeout_stops_the_process_group_before_any_snapshot(self):
        # Given a stuck session with descendants.
        with patch.object(subprocess, "Popen") as start, patch.object(delivery.os, "killpg") as stop:
            process = start.return_value.__enter__.return_value
            process.pid = 1234
            process.communicate.side_effect = subprocess.TimeoutExpired("stub", 1)
            # When the deadline expires, then the owned group is stopped and the error propagates.
            with self.assertRaises(subprocess.TimeoutExpired):
                delivery.run_client(["stub"], ".", {}, "task", None, None)
            self.assertTrue(start.call_args.kwargs["start_new_session"])
            stop.assert_called_once_with(1234, signal.SIGKILL)
            process.wait.assert_called_once_with(timeout=10)
