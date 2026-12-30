"""Verify the exact task role protocol delivered through the private launcher."""

import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

from infrastructure.artifacts import RUNNER


class RoleProtocol(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        stub = self.home / "fixture.py"
        stub.write_text("import json, sys\nprint(json.dumps([sys.argv[1:], sys.stdin.read()]))\n")
        self.request = "The original request and frozen inline guidance."
        self.policy = {"client": [sys.executable, "-I", "-B", str(stub)],
                       "deadline": time.monotonic() + 30, "model": "gpt-6.1-terra", "effort": "low",
                       "service": "fast", "request_sha256": hashlib.sha256(self.request.encode()).hexdigest()}

    def invoke(self, request):
        (self.home / "wallet-role.json").write_text(json.dumps(self.policy))
        prompt = "Role instruction\n\n" + json.dumps({"role": "planner", "request": request})
        result = subprocess.run([sys.executable, "-I", "-B", RUNNER / "src/infrastructure/experiment_role.py",
                                 "exec", "--ignore-user-config", "--model", "gpt-6.1-terra",
                                 "-c", 'model_reasoning_effort="low"', "-"],
                                input=prompt, env={"HOME": str(self.home)}, text=True, capture_output=True,
                                start_new_session=True, timeout=30)
        return result, prompt

    def test_role_receives_pinned_service_and_unchanged_guidance(self):
        # Given the complete frozen request, when the local client receives the role.
        result, prompt = self.invoke(self.request)
        # Then its stdin is unchanged and the requested service is explicit.
        self.assertEqual(0, result.returncode, result.stderr)
        args, delivered = json.loads(result.stdout)
        self.assertEqual(prompt, delivered)
        self.assertIn('service_tier="fast"', args)
        self.assertEqual(self.policy["request_sha256"],
                         json.loads((self.home / "dispatch.jsonl").read_text())["request_sha256"])

    def test_no_client_after_guidance_drift_or_deadline(self):
        # Given omitted guidance or a previously expired attempt.
        for request in ("different", self.request):
            if request == self.request:
                self.policy["deadline"] = 0
            # When the role is invoked, then no downstream client is reached.
            result, _ = self.invoke(request)
            self.assertNotEqual(0, result.returncode)
            self.assertEqual("", result.stdout)
