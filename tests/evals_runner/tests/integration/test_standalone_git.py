"""Exercise standalone Codex with a local Git task and controlled processes."""

import json
import os
import shlex
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

from infrastructure.comparison_project import capture, prepare
from infrastructure.delivery_project import git, tree_hash
from infrastructure.experiment_codex import access_stop, check_reads, run_codex


class StandaloneGit(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.original = self.root / "original"
        self.original.mkdir()
        git(self.original, "init", "--quiet", "--template=", "-b", "main")
        note = self.original / "public docs" / "intro.txt"
        note.parent.mkdir()
        note.write_text("Public starter content\n")
        git(self.original, "add", "--all")
        git(self.original, "commit", "-qm", "Add starter content")
        self.attempt = self.root / "attempt"
        source = {"name": "project", "type": "git", "source": str(self.original), "revision": "main"}
        self.binding = prepare(self.attempt, source=source)
        self.guidance = self.attempt / "guidance"
        (self.guidance / "rules").mkdir(parents=True)
        (self.guidance / "rules/review.md").write_text("Review against the task.\n")

    def test_reads_the_selected_base_and_reported_failure_names_the_relative_file(self):
        # Given a sandbox control that executes only the local read probe.
        home = self.root / "host"
        client = home / ".local/bin/codex"
        client.parent.mkdir(parents=True)
        client.write_text('#!/bin/sh\n[ "$1" = sandbox ] && [ "$4" = -- ] || exit 99\nshift 4\nexec "$@"\n')
        client.chmod(0o700)
        self.enterContext(patch.dict(os.environ, HOME=str(home)))

        # When checking the prepared inputs, then no project-specific paths are required.
        check_reads(self.binding, self.guidance, "skills", "planning")

        # When a tracked starter file goes missing, then the preflight still checks that file.
        (self.binding.project / "public docs/intro.txt").unlink()
        with self.assertRaisesRegex(ValueError, r"failed to read project/public docs/intro\.txt$") as failure:
            check_reads(self.binding, self.guidance, "skills", "planning")
        self.assertNotIn(str(self.root), str(failure.exception))

    def test_access_denial_requires_a_file_supplied_to_the_git_task(self):
        # Given equivalent root read failures for a supplied file and an unrelated path.
        for path, expected in ((self.binding.project / "public docs/intro.txt", "environment-error"),
                               (self.binding.project / "TASK.md", "reported-access-concern")):
            with self.subTest(path=path):
                command = {"type": "command_execution", "command": shlex.join(["cat", str(path)]), "exit_code": 1,
                           "status": "failed", "aggregated_output": f"cat: {path}: Permission denied\n"}
                events = [{"type": "thread.started", "thread_id": "root"},
                          {"type": "item.completed", "item": command}, {"type": "turn.completed"}]
                (self.attempt / "trace.jsonl").write_text("\n".join(map(json.dumps, events)))

                # When verifying the read failure, then only the supplied file confirms an environment error.
                stop, _ = access_stop(self.attempt, self.binding, self.guidance)
                self.assertEqual(expected, stop)

    def test_offline_skills_review_and_implementation_use_the_generic_task(self):
        # Given a skills variant with a delegated review and a synthetic local transport.
        requested = {"provider": "openai", "model": "gpt-fixture", "effort": "medium", "service_tier": "priority"}
        variant = {"adapter": "skills", "requested": requested, "skills": ["define-task", "implement-change"],
                   "rules": False, "skills_plan": "delegated", "guidance_sha256": tree_hash(self.guidance),
                   "prompt": "Create and commit answer.txt containing ready followed by a newline."}

        # When the standalone workflow plans, reviews and implements the selected task.
        unused_login = self.root / "unused-login"
        result = run_codex(self.attempt, self.binding, variant, unused_login, time.monotonic() + 20, 10,
                           self.fail, fixture="git")

        # Then it records separate sessions, a generic review and one clean commit on the disposable branch.
        self.assertEqual("completed", result["workflow"]["stop"], result)
        self.assertTrue(result["workflow"]["planning"]["approved"])
        self.assertTrue(result["usage_complete"])
        self.assertEqual({"planning", "review", "implementation"}, {row["phase"] for row in result["sessions"]})
        self.assertTrue(all(row["observed"] == requested for row in result["sessions"]))
        review_prompt = (self.attempt / "review/prompt.txt").read_text()
        self.assertNotIn("Wallet", review_prompt)
        self.assertEqual(variant["prompt"], json.loads(review_prompt.splitlines()[-1])["request"])
        self.assertIn("answer.txt", result["handoff"])
        snapshot = self.root / "snapshot"
        captured = capture(self.binding, snapshot)
        self.assertEqual(("delivered", 1, True), (captured["state"], captured["commits"], captured["clean"]))
        self.assertEqual(b"ready\n", (snapshot / "answer.txt").read_bytes())
        self.assertFalse((self.original / "answer.txt").exists())
