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

    def freeze_delivery(self):
        from infrastructure.experiment_store import freeze
        from fixtures.definition import example

        row = {}
        outcome = dict(binding=self.binding, handoff="Observed the input.", approval_seconds=0, sessions=[],
                       usage_complete=False, gaps=[], workflow={"stop": "completed"})
        freeze(self.attempt, row, outcome, 1, example())
        return row

    def test_response_is_available_to_graders_even_when_the_selected_tree_did_not_change(self):
        # Given a response about the supplied history with no new commits.
        # When freezing, then the response remains attributable to that base and the empty change set.
        row = self.freeze_delivery()
        self.assertEqual(("delivered", 0), (row["capture"]["state"], row["capture"]["commits"]))
        self.assertEqual("Observed the input.", (self.attempt / "candidate/handoff.txt").read_text())

    def test_merge_receipt_includes_changes_made_only_at_merge_in_recorded_order(self):
        # Given independent branches and an extra delivery in the merge commit itself.
        project = self.binding.project
        for branch in ("feature", "main"):
            git(project, "switch", *(["-c"] if branch == "feature" else []), branch)
            (project / branch).write_text(branch)
            git(project, "add", branch)
            git(project, "commit", "-qm", "Add " + branch)
        git(project, "merge", "--no-ff", "--no-commit", "feature")
        (project / "merge").write_text("Only at merge\n")
        git(project, "add", "merge")
        git(project, "commit", "-qm", "Merge feature")
        # When freezing, then every commit and the merge-only line reach the commits grader.
        row = self.freeze_delivery()
        history = (self.attempt / "candidate/commits.txt").read_text()
        ids = [line.split()[1] for line in history.splitlines() if line.startswith("commit ")]
        self.assertEqual(3, len(ids))
        self.assertEqual([item["revision"] for item in row["capture"]["commit_details"]], ids)
        self.assertIn("+Only at merge", history)
