"""Offline smoke test for the installed package using a real Codex client."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import unittest


REPO = Path(__file__).resolve().parents[1]
CODEX = os.environ.get("CODEX_BIN", "codex")


def install_packages(root, env):
    checkout = root / "fixture checkout"
    checkout.mkdir()
    shutil.copy2(REPO / "install.sh", checkout)
    for folder in ("install", "rules", "skills", "config", "clients"):
        shutil.copytree(REPO / folder, checkout / folder, symlinks=True)
    for package in ("all", "codex"):
        subprocess.run(["/bin/bash", checkout / "install.sh", package, "--apply"],
                       cwd=root, env=env, check=True, stdout=subprocess.DEVNULL, timeout=60)


def list_skills(cwd, env):
    """Query the same catalog as the picker, including explicit-only skills."""
    with subprocess.Popen([CODEX, "app-server", "--stdio"], cwd=cwd, env=env,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as server:
        def send(method, params, request_id=None):
            message = {"method": method, "params": params}
            if request_id is not None:
                message["id"] = request_id
            print(json.dumps(message), file=server.stdin, flush=True)
            if request_id is None:
                return
            for line in server.stdout:
                response = json.loads(line)
                if response.get("id") == request_id:
                    if "error" in response:
                        raise RuntimeError(response["error"])
                    return response["result"]
            raise RuntimeError(f"Codex closed the connection before replying to {method}")

        timeout = threading.Timer(30, server.kill)
        timeout.start()
        try:
            send("initialize", {"clientInfo": {"name": "ai-config-check", "version": "1"}}, 1)
            send("initialized", {})
            result = send("skills/list", {"cwds": [str(cwd)], "forceReload": True}, 2)
            return result["data"][0]
        finally:
            timeout.cancel()
            server.kill()


class CodexDiscoveryTest(unittest.TestCase):
    def test_user_skills_roles_and_instructions_from_an_unrelated_directory(self):
        # Given a disposable home with both packages and no account or existing catalog.
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            home, cwd = root / "user home", root / "project"
            cwd.mkdir()
            env = {"HOME": str(home), "CODEX_HOME": str(home / ".codex"), "PATH": os.environ["PATH"]}
            install_packages(root, env)

            # When Codex scans for skills and renders the initial prompt without a model call.
            catalog = list_skills(cwd, env)
            prompt = subprocess.check_output([CODEX, "debug", "prompt-input"], cwd=cwd,
                                             env=env, text=True, timeout=30)

            # Then the picker offers each user skill once, including explicit-only procedures.
            skills = [path.parent for path in (REPO / "skills").glob("*/SKILL.md") if path.read_text().strip()]
            self.assertEqual([], catalog["errors"])
            self.assertCountEqual([skill.name for skill in skills],
                                  [item["name"] for item in catalog["skills"]
                                   if item["scope"] == "user" and item["enabled"] and not item.get("pluginId")])

            # And the prompt includes the global rules, roles and only the automatic skills.
            self.assertIn((REPO / "rules/collaboration.md").read_text().splitlines()[0], prompt)
            for role in (REPO / "clients/codex/agents").glob("*.toml"):
                self.assertIn(f"{role.stem}:", prompt)
            for skill in skills:
                policy = (skill / "agents/openai.yaml").read_text()
                automatic = "allow_implicit_invocation: false" not in policy
                self.assertEqual(automatic, f"- {skill.name}:" in prompt, skill.name)


if __name__ == "__main__":
    unittest.main()
