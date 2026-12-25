"""Exercise the Codex agent temporary workspace helper through its CLI."""

import json
import os
from pathlib import Path
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import unittest
import uuid


HELPER = (
    Path(__file__).resolve().parents[1]
    / "clients/codex/agent-temp/skills/agent-temp/scripts/scratch.py"
)
TEMP_ROOT = Path("/tmp").resolve()
AGENT_ROOT = TEMP_ROOT / f"codex-agent-temp-{os.getuid()}"
TIMEOUT = 5


def clean_owner(owner_path):
    if AGENT_ROOT.is_symlink():
        raise AssertionError(f"Refusing fixture cleanup through {AGENT_ROOT}")
    if owner_path.is_symlink():
        owner_path.unlink()
    else:
        try:
            shutil.rmtree(owner_path)
        except FileNotFoundError:
            pass


class AgentTempTest(unittest.TestCase):
    def setUp(self):
        self.outside = Path(self.enterContext(tempfile.TemporaryDirectory(dir=TEMP_ROOT)))

    def new_owner(self):
        owner = str(uuid.uuid4())
        owner_path = AGENT_ROOT / owner
        self.assertFalse(os.path.lexists(owner_path))
        self.addCleanup(clean_owner, owner_path)
        return owner

    def invoke(self, owner, *args, payload=None):
        env = os.environ.copy()
        env.pop("CODEX_THREAD_ID", None)
        if owner is not None:
            env["CODEX_THREAD_ID"] = owner
        return subprocess.run(
            [sys.executable, "-I", str(HELPER), *args],
            env=env,
            input=payload if payload is not None else "",
            capture_output=True,
            text=True,
            timeout=TIMEOUT,
        )

    def cli(self, owner, *args, status=0):
        result = self.invoke(owner, *args)
        self.assertEqual(result.returncode, status, result.stderr)
        return result.stdout.strip()

    def assert_workspace_path(self, owner, path):
        self.assertEqual(path.parent, AGENT_ROOT / owner)
        self.assertRegex(path.name, r"\A[0-9a-f]{32}\Z")

    def create(self, owner):
        workspace = Path(self.cli(owner, "create"))
        self.assert_workspace_path(owner, workspace)
        self.assertEqual(workspace.resolve(strict=True), workspace)
        self.assertTrue(workspace.is_dir())
        self.assertEqual(stat.S_IMODE(workspace.stat().st_mode), 0o700)
        (workspace / "fixture").write_text("disposable", encoding="utf-8")
        return workspace

    def hook(self, owner, payload):
        result = self.invoke(owner, "hook", payload=payload)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {})

    def test_release_preserves_workspace_until_swept_by_its_owner(self):
        # given: one owner has two workspaces and another has one
        owner = self.new_owner()
        neighbor = self.new_owner()
        released = self.create(owner)
        unreleased = self.create(owner)
        other = self.create(neighbor)

        # when: the owner releases the same token twice
        self.cli(owner, "release", released.name)
        self.cli(owner, "release", released.name)

        # then: the released workspace is still usable until sweep
        self.assertEqual((released / "fixture").read_text(encoding="utf-8"), "disposable")

        # when: the neighbor sweeps and the owner sweeps twice
        self.cli(neighbor, "sweep")
        self.assertTrue(released.is_dir())
        self.cli(owner, "sweep")
        self.cli(owner, "sweep")

        # then: only the released workspace disappears
        self.assertFalse(os.path.lexists(released))
        self.assertTrue(unreleased.is_dir())
        self.assertTrue(other.is_dir())

    def test_stop_hooks_sweep_only_the_released_workspaces_of_the_event_owner(self):
        # given: both the primary session and subagent have mixed workspace state
        parent = self.new_owner()
        child = self.new_owner()
        parent_ready, parent_live = self.create(parent), self.create(parent)
        child_ready, child_live = self.create(child), self.create(child)
        self.cli(parent, "release", parent_ready.name)
        self.cli(child, "release", child_ready.name)
        stop = {
            "hook_event_name": "Stop",
            "session_id": parent,
            "transcript_path": str(self.outside / "session.jsonl"),
            "cwd": str(self.outside),
            "stop_hook_active": False,
        }
        subagent_stop = {
            **stop,
            "hook_event_name": "SubagentStop",
            "agent_id": child,
            "agent_type": "worker",
            "agent_transcript_path": str(self.outside / "subagent.jsonl"),
        }

        # when: the subagent event is delivered twice in the primary environment
        for _ in range(2):
            self.hook(parent, json.dumps(subagent_stop))

        # then: the subagent's released workspace is gone
        self.assertFalse(os.path.lexists(child_ready))
        self.assertTrue(parent_ready.is_dir())
        self.assertTrue(child_live.is_dir())
        self.assertTrue(parent_live.is_dir())

        # when: the primary stop event is delivered twice
        for _ in range(2):
            self.hook(None, json.dumps(stop))

        # then: the primary released workspace is gone and both live workspaces remain
        self.assertFalse(os.path.lexists(parent_ready))
        self.assertTrue(parent_live.is_dir())
        self.assertTrue(child_live.is_dir())

    def test_incomplete_or_ambiguous_hooks_leave_released_workspaces_alone(self):
        # given: the environment, session and agent IDs can each point to released work
        parent = self.new_owner()
        child = self.new_owner()
        parent_ready, child_ready = self.create(parent), self.create(child)
        self.cli(parent, "release", parent_ready.name)
        self.cli(child, "release", child_ready.name)
        subagent = {"hook_event_name": "SubagentStop", "session_id": parent}
        payloads = {
            "empty": "",
            "invalid JSON": "{",
            "non-object JSON": "[]",
            "unknown event": json.dumps({"hook_event_name": "Other", "session_id": parent}),
            "missing stop session": json.dumps({"hook_event_name": "Stop", "agent_id": child}),
            "ambiguous stop": json.dumps({"hook_event_name": "Stop", "session_id": parent, "agent_id": child}),
            "missing subagent": json.dumps(subagent),
            "missing parent": json.dumps({"hook_event_name": "SubagentStop", "agent_id": child}),
            "parent as subagent": json.dumps({**subagent, "agent_id": parent}),
            "path as subagent": json.dumps({**subagent, "agent_id": str(self.outside)}),
            "wrong subagent type": json.dumps({**subagent, "agent_id": [child]}),
            "duplicate subagent": (
                f'{{"hook_event_name": "SubagentStop", "session_id": "{parent}", '
                f'"agent_id": "{parent}", "agent_id": "{child}"}}'
            ),
        }

        for name, payload in payloads.items():
            with self.subTest(payload=name):
                # when: the malformed or unsupported event is delivered
                self.hook(parent, payload)

                # then: neither identity's released data is touched
                self.assertTrue(parent_ready.is_dir())
                self.assertTrue(child_ready.is_dir())

    def test_release_rejects_foreign_missing_and_path_tokens(self):
        # given: a token belongs to a different owner
        owner = self.new_owner()
        neighbor = self.new_owner()
        other = self.create(neighbor)
        sentinel = self.outside / "sentinel"
        sentinel.write_text("retain", encoding="utf-8")

        # when: the owner tries foreign, missing or path-shaped tokens
        for token in (other.name, uuid.uuid4().hex, str(self.outside), f"../{other.name}"):
            with self.subTest(token=token):
                self.assertNotEqual(self.invoke(owner, "release", token).returncode, 0)
        self.cli(owner, "sweep")
        self.cli(neighbor, "sweep")

        # then: the foreign workspace and unrelated data remain
        self.assertTrue(other.is_dir())
        self.assertEqual(sentinel.read_text(encoding="utf-8"), "retain")

    def test_create_and_run_require_a_valid_identity_and_run_requires_a_command(self):
        # given: an absent ID, a path-shaped ID and valid fixture ID
        owner = self.new_owner()
        marker = self.outside / "executed"
        command = (
            sys.executable,
            "-c",
            "from pathlib import Path; import sys; Path(sys.argv[1]).touch()",
            str(marker),
        )

        # when: the helper receives invalid arguments
        for identity in (None, "", str(self.outside)):
            with self.subTest(identity=identity):
                self.assertNotEqual(self.invoke(identity, "create").returncode, 0)
                self.assertNotEqual(self.invoke(identity, "run", "--", *command).returncode, 0)
        self.assertNotEqual(self.invoke(owner, "run", "--").returncode, 0)

        # then: it neither executes a command nor creates an owned workspace
        self.assertFalse(marker.exists())
        self.assertFalse(os.path.lexists(AGENT_ROOT / owner))

    def test_sweep_keeps_outside_files_when_a_released_workspace_contains_symlinks(self):
        # given: a released workspace has a link to a separate disposable fixture
        owner = self.new_owner()
        workspace = self.create(owner)
        sentinel = self.outside / "sentinel"
        sentinel.write_text("retain", encoding="utf-8")
        (workspace / "outside").symlink_to(self.outside, target_is_directory=True)
        self.cli(owner, "release", workspace.name)

        # when: the owner sweeps
        self.cli(owner, "sweep")

        # then: the workspace is removed without following the link
        self.assertFalse(os.path.lexists(workspace))
        self.assertEqual(sentinel.read_text(encoding="utf-8"), "retain")

    def test_sweep_keeps_symlink_and_directory_replacements_for_released_workspaces(self):
        # given: released workspace paths are replaced with a directory and an outside link
        owner = self.new_owner()
        directory = self.create(owner)
        link = self.create(owner)
        sentinel = self.outside / "sentinel"
        sentinel.write_text("retain", encoding="utf-8")
        for original in (directory, link):
            self.cli(owner, "release", original.name)
            original.rename(original.with_name(f"moved-{original.name}"))
        directory.mkdir(mode=0o700)
        (directory / "replacement").write_text("retain", encoding="utf-8")
        link.symlink_to(self.outside, target_is_directory=True)

        # when: the owner sweeps
        self.cli(owner, "sweep", status=1)

        # then: the replacements, original directories and outside data remain intact
        self.assertEqual((directory / "replacement").read_text(encoding="utf-8"), "retain")
        self.assertTrue(link.is_symlink())
        for original in (directory, link):
            self.assertTrue((original.with_name(f"moved-{original.name}") / "fixture").is_file())
        self.assertEqual(sentinel.read_text(encoding="utf-8"), "retain")

    def test_sweep_preserves_a_recreated_directory_after_manual_removal(self):
        # Given a released workspace removed before its receipt was retired.
        owner = self.new_owner()
        path = self.create(owner)
        self.cli(owner, "release", path.name)
        shutil.rmtree(path)
        path.mkdir(mode=0o700)
        sentinel = path / "new"
        sentinel.touch()

        # When the same path is swept, even a recycled inode is insufficient.
        self.cli(owner, "sweep", status=1)

        # Then the replacement survives.
        self.assertTrue(sentinel.exists())

    def test_sweep_refuses_an_owner_directory_redirected_by_symlink(self):
        # given: a released workspace has moved outside the agent root
        owner = self.new_owner()
        workspace = self.create(owner)
        self.cli(owner, "release", workspace.name)
        moved = self.outside / "moved-owner"
        workspace.parent.rename(moved)
        workspace.parent.symlink_to(moved, target_is_directory=True)

        # when: the owner sweeps through the CLI and its stop hook
        self.cli(owner, "sweep", status=1)
        self.hook(owner, json.dumps({"hook_event_name": "Stop", "session_id": owner}))

        # then: the moved workspace is still intact
        self.assertTrue((moved / workspace.name / "fixture").is_file())

    def test_run_exports_private_temp_paths_and_cleans_on_ordinary_exit(self):
        script = """
import json
import os
from pathlib import Path
import stat
import sys

names = ("TMPDIR", "TEMP", "TMP", "AGENT_TMPDIR")
paths = [os.environ[name] for name in names]
workspace = Path(paths[-1])
(workspace / "file").touch()
print(json.dumps([paths, stat.S_IMODE(workspace.stat().st_mode), sys.argv[2]]))
sys.exit(int(sys.argv[1]))
"""
        for status in (0, 47):
            with self.subTest(status=status):
                # given: a command that uses its temp environment and receives a literal argument
                owner = self.new_owner()
                argument = "some spaces and $shell text"

                # when: the command exits normally with its chosen status
                output = self.cli(
                    owner, "run", "--", sys.executable, "-c", script, str(status), argument,
                    status=status,
                )

                # then: all four variables point to the private workspace, which is deleted
                paths, mode, received = json.loads(output)
                workspace = Path(paths[-1])
                self.assert_workspace_path(owner, workspace)
                self.assertEqual(paths, [str(workspace)] * 4)
                self.assertEqual(mode, 0o700)
                self.assertEqual(received, argument)
                self.assertFalse(os.path.lexists(workspace))

    def test_active_command_refuses_release_until_foreground_work_finishes(self):
        # Given another released directory and a command that still needs its own files.
        owner = self.new_owner()
        ready = self.create(owner)
        self.cli(owner, "release", ready.name)
        command = """
import json, os, subprocess, sys
from pathlib import Path

helper = [sys.executable, "-I", sys.argv[1]]
path = Path(os.environ["AGENT_TMPDIR"])
release = subprocess.run([*helper, "release", path.name], capture_output=True)
event = {"hook_event_name": "Stop", "session_id": os.environ["CODEX_THREAD_ID"]}
subprocess.run([*helper, "hook"], input=json.dumps(event), text=True, capture_output=True, check=True)
print(json.dumps([str(path), release.returncode, path.is_dir()]))
"""
        # When release and a hook run while the foreground process is alive.
        output = self.cli(owner, "run", "--", sys.executable, "-c", command, str(HELPER))
        path, status, still_active = json.loads(output)

        # Then the hook cleans only released data, and run cleans after exit.
        self.assertNotEqual(status, 0)
        self.assertTrue(still_active)
        self.assertFalse(ready.exists())
        self.assertFalse(Path(path).exists())

    def test_run_leaves_workspace_unreleased_after_child_signal(self):
        # given: a command prints its workspace and terminates itself with SIGTERM
        owner = self.new_owner()
        script = """
import os
import signal
print(os.environ["AGENT_TMPDIR"], flush=True)
os.kill(os.getpid(), signal.SIGTERM)
"""
        # when: run returns and the same agent sweeps
        result = self.invoke(owner, "run", "--", sys.executable, "-c", script)
        self.assertEqual(result.returncode, 128 + signal.SIGTERM)
        workspace = Path(result.stdout.strip())
        self.assertIn(str(workspace), result.stderr)
        self.assert_workspace_path(owner, workspace)
        self.cli(owner, "sweep")

        # then: the workspace was preserved and never made eligible for sweep
        self.assertTrue(workspace.is_dir())

    def test_run_leaves_workspace_unreleased_while_its_process_group_is_live(self):
        # given: a same-group descendant stays live until the test closes a fixture FIFO
        owner = self.new_owner()
        gate = self.outside / "gate"
        os.mkfifo(gate, mode=0o600)
        gate_fd = os.open(gate, os.O_RDWR | os.O_NONBLOCK)
        self.addCleanup(os.close, gate_fd)
        descendant = """
import os
import select
import sys

gate = os.open(sys.argv[1], os.O_RDONLY | os.O_NONBLOCK)
print("ready", flush=True)
select.select([gate], [], [], 10)
"""
        leader = r"""
import os
import subprocess
import sys

child = subprocess.Popen(
    [sys.executable, "-c", *sys.argv[1:]],
    stdin=subprocess.DEVNULL,
    stdout=subprocess.PIPE,
    stderr=subprocess.DEVNULL,
    text=True,
)
with child.stdout:
    assert child.stdout.readline() == "ready\n"
print(os.environ["AGENT_TMPDIR"])
"""
        # when: the leader exits normally and the same agent sweeps
        output = self.cli(owner, "run", "--", sys.executable, "-c", leader, descendant, str(gate))
        workspace = Path(output)
        self.assert_workspace_path(owner, workspace)
        self.cli(owner, "sweep")

        # then: the live group keeps the workspace out of sweep
        self.assertTrue(workspace.is_dir())


if __name__ == "__main__":
    unittest.main()
