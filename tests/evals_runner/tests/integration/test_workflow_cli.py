"""Verify workflow CLI dispatch to the offline and Docker test modes."""

import sys
import unittest
from unittest.mock import patch

from evaluate import main
from infrastructure.artifacts import RUNNER


class WorkflowCLITest(unittest.TestCase):
    def test_workflow_dispatches_existing_test_script_and_selects_docker_mode(self):
        # Given both supported workflow modes and a subprocess boundary.
        script = RUNNER / "tests/functional/test_pipeline_e2e.py"
        self.assertTrue(script.is_file())
        for arguments, expected_mode in ((["workflow"], "0"), (["workflow", "--docker"], "1")):
            with self.subTest(arguments=arguments), patch("infrastructure.cli_io.subprocess.call", return_value=7) as call:
                # When the evaluation CLI dispatches the workflow.
                result = main(arguments)

                # Then it executes the relocated script, passes the mode, and preserves its status.
                self.assertEqual(7, result)
                call.assert_called_once()
                self.assertEqual([sys.executable, "-B", str(script), "-v"], call.call_args.args[0])
                self.assertEqual(expected_mode, call.call_args.kwargs["env"]["AI_DELIVERY_E2E_DOCKER"])
