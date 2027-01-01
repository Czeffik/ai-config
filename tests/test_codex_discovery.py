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


def codex_catalog(cwd, env, method):
    """Query a local discovery catalog without opening a model session."""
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
            params = {"cwds": [str(cwd)]}
            if method == "skills/list":
                params["forceReload"] = True
            result = send(method, params, 2)
            return result["data"][0]
        finally:
            timeout.cancel()
            server.kill()


class CodexDiscoveryTest(unittest.TestCase):
    def test_optional_agent_temp_plugin_registers_its_skill_and_both_stop_hooks(self):
        # Given an empty home, outside the marketplace and the repo.
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            home, cwd = root / "home", root / "project"
            (home / ".codex").mkdir(parents=True)
            cwd.mkdir()
            env = {"HOME": str(home), "CODEX_HOME": str(home / ".codex"), "PATH": os.environ["PATH"]}
            plugin = "agent-temp@ai-config-local"

            # When the plugin is installed only in that home.
            for args in (["marketplace", "add", str(REPO / "clients/codex")], ["add", plugin]):
                subprocess.run([CODEX, "plugin", *args], cwd=cwd, env=env, check=True,
                               stdout=subprocess.DEVNULL, timeout=30)

            # Then the local client discovers the packaged skill and its untrusted hooks.
            skills = codex_catalog(cwd, env, "skills/list")
            hooks = codex_catalog(cwd, env, "hooks/list")
            self.assertEqual([], skills["errors"])
            self.assertEqual([], hooks["errors"])
            self.assertEqual(["agent-temp:agent-temp"], [
                item["name"] for item in skills["skills"] if item.get("pluginId") == plugin and item["enabled"]
            ])
            owned = [hook for hook in hooks["hooks"] if hook.get("pluginId") == plugin]
            self.assertCountEqual(["stop", "subagentStop"], [hook["eventName"] for hook in owned])
            for hook in owned:
                self.assertEqual("untrusted", hook["trustStatus"])
                self.assertTrue(Path(hook["sourcePath"]).is_relative_to(home))

    def test_user_skills_roles_and_instructions_from_an_unrelated_directory(self):
        # Given a disposable home with both packages and no account or existing catalog.
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            home, cwd = root / "user home", root / "project"
            cwd.mkdir()
            env = {"HOME": str(home), "CODEX_HOME": str(home / ".codex"), "PATH": os.environ["PATH"]}
            install_packages(root, env)

            # When Codex scans for skills and renders the initial prompt without a model call.
            catalog = codex_catalog(cwd, env, "skills/list")
            hooks = codex_catalog(cwd, env, "hooks/list")
            prompt = subprocess.check_output([CODEX, "debug", "prompt-input"], cwd=cwd,
                                             env=env, text=True, timeout=30)

            # Then the picker offers each user skill once, including explicit-only procedures.
            skills = [path.parent for path in (REPO / "skills").glob("*/SKILL.md") if path.read_text().strip()]
            self.assertEqual([], catalog["errors"])
            self.assertCountEqual([skill.name for skill in skills],
                                  [item["name"] for item in catalog["skills"]
                                   if item["scope"] == "user" and item["enabled"] and not item.get("pluginId")])
            authoring, = [item for item in catalog["skills"] if item["name"] == "define-experiment"]
            self.assertTrue(authoring["enabled"])
            self.assertEqual("user", authoring["scope"])
            self.assertNotIn("- define-experiment:", prompt)
            self.assertIn("Use $define-experiment", (home / ".agents/skills/define-experiment/agents/openai.yaml").read_text())

            # And the prompt includes the global rules, roles and only the automatic skills.
            self.assertIn((REPO / "rules/collaboration.md").read_text().splitlines()[0], prompt)
            for role in (REPO / "clients/codex/agents").glob("*.toml"):
                self.assertIn(f"{role.stem}:", prompt)
            for skill in skills:
                policy = (skill / "agents/openai.yaml").read_text()
                automatic = "allow_implicit_invocation: false" not in policy
                self.assertEqual(automatic, f"- {skill.name}:" in prompt, skill.name)

            # And Codex discovers the cleanup role without the agent-temp plugin or hooks.
            self.assertIn("cleanup:", prompt)
            self.assertFalse(any(item.get("pluginId") == "agent-temp@ai-config-local"
                                 for item in catalog["skills"]))
            self.assertEqual([], hooks["errors"])
            self.assertEqual([], hooks["hooks"])


if __name__ == "__main__":
    unittest.main()
