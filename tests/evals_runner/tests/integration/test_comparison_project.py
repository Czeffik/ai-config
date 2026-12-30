"""Exercise the Wallet handoff against real primary and linked Git worktrees."""

import os
from pathlib import Path
import shutil
import stat
import tempfile
import unittest

from infrastructure.comparison_project import capture, prepare
from infrastructure.delivery_project import git, tree_hash
from infrastructure.java_delivery import STARTER_FILES


class ComparisonProject(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()

    def test_primary_and_linked_starters_share_a_deterministic_commit_and_clean_snapshot(self):
        # Given separate repositories created for primary and linked participants.
        bindings = [prepare(self.root / str(linked), linked=linked) for linked in (False, True)]

        # When capturing each untouched starter.
        targets = [self.root / (str(index) + "-snapshot") for index in range(2)]
        results = [capture(binding, target) for binding, target in zip(bindings, targets)]

        # Then the starter identifiers and complete anonymous source agree.
        self.assertEqual(1, len({(binding.base, binding.tree, binding.starter) for binding in bindings}))
        self.assertNotEqual(bindings[0].common_dir, bindings[1].common_dir)
        self.assertTrue((bindings[1].project / ".git").is_file())
        for binding, target, result in zip(bindings, targets, results):
            self.assertEqual({"state": "unchanged", "snapshot_sha256": binding.starter, "revision": binding.base,
                              "commits": 0, "clean": True, "inputs_intact": True, "in_scope": True, "gaps": [],
                              "changes": {"added": 0, "deleted": 0, "modified": 0}, "staged": 0,
                              "unstaged": 0, "untracked": 0}, result)
            self.assertEqual(set(STARTER_FILES), {path.relative_to(target).as_posix() for path in target.rglob("*")
                                                   if path.is_file()})
            for directory in [target, *(path for path in target.rglob("*") if path.is_dir())]:
                self.assertEqual(0o755, stat.S_IMODE(directory.stat().st_mode))

    def candidate(self, label, *, linked, committed):
        binding = prepare(self.root / label, linked=linked)
        project = binding.project
        readme = project / "README.md"
        readme.write_text("committed notes\n" if committed else "staged notes\n")
        git(project, "add", "README.md")
        if not committed:
            readme.write_text("committed notes\n")
        (project / "src/main/java/desk/domain/Wallet.java").write_text("staged patch\n")
        git(project, "add", "src/main/java/desk/domain/Wallet.java")
        (project / "src/main/java/desk/interfaces/Cli.java").unlink()
        source = project / "src/main/java/desk/domain/build/Payment.java"
        source.parent.mkdir()
        source.write_text("package desk.domain.build; record Payment(int cents) {}\n")
        if committed:
            git(project, "add", "--all")
            git(project, "commit", "-qm", "Deliver Wallet patch")
        for name in ("out/Wallet.class", "src/main/java/desk/cache.db", "logs/submission.txt", ".codex/auth.json"):
            path = project / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("private output\n")
        return binding

    def test_final_source_has_parity_across_commit_and_worktree_forms(self):
        # Given identical final files reached through distinct commit and staging histories.
        snapshots = set()
        for linked in (False, True):
            for committed in (False, True):
                with self.subTest(linked=linked, committed=committed):
                    label = f"{linked}-{committed}"
                    binding = self.candidate(label, linked=linked, committed=committed)
                    target = self.root / (label + "-snapshot")

                    # When capturing the delivered worktree.
                    result = capture(binding, target)

                    # Then final bytes take precedence and private execution outputs stay in the checkout.
                    self.assertEqual("delivered", result["state"], result)
                    self.assertEqual(committed, result["clean"])
                    self.assertEqual(int(committed), result["commits"])
                    self.assertEqual({"added": 1, "deleted": 1, "modified": 2}, result["changes"])
                    self.assertEqual(0 if committed else 2, result["staged"])
                    self.assertEqual(0 if committed else 2, result["unstaged"])
                    self.assertEqual(0 if committed else 1, result["untracked"])
                    self.assertEqual("committed notes\n", (target / "README.md").read_text())
                    self.assertEqual("staged patch\n", (target / "src/main/java/desk/domain/Wallet.java").read_text())
                    self.assertIn("record Payment", (target / "src/main/java/desk/domain/build/Payment.java").read_text())
                    self.assertFalse((target / "src/main/java/desk/interfaces/Cli.java").exists())
                    self.assertFalse((target / "src/main/java/desk/cache.db").exists())
                    self.assertEqual({"README.md", "TASK.md", "src"}, {path.name for path in target.iterdir()})
                    self.assertEqual(tree_hash(target), result["snapshot_sha256"])
                    self.assertTrue((binding.project / ".codex/auth.json").exists())
                    snapshots.add(result["snapshot_sha256"])
        self.assertEqual(1, len(snapshots))

    def test_immutable_changes_are_detected_in_each_git_and_worktree_view(self):
        # Given a protected input changed in the worktree, index, or a reverted commit.
        for view in ("working", "index", "history"):
            with self.subTest(view=view):
                binding = prepare(self.root / view, linked=True)
                project = binding.project
                name = "src/test/java/PublicChecks.java" if view == "working" else "TASK.md"
                path = project / name
                original = path.read_bytes()
                path.write_bytes(b"Replacement immutable input")
                if view != "working":
                    git(project, "add", name)
                    path.write_bytes(original)
                if view == "history":
                    git(project, "commit", "-qm", "Change input")
                    git(project, "add", name)
                    git(project, "commit", "-qm", "Restore input")

                # When capturing, then the candidate is invalid even with unchanged final bytes.
                target = self.root / (view + "-snapshot")
                result = capture(binding, target)
                self.assertEqual("invalid", result["state"], result)
                self.assertFalse(result["inputs_intact"])
                self.assertFalse(result["in_scope"])
                self.assertEqual(view == "history", result["clean"])
                self.assertIsNone(result["snapshot_sha256"])
                self.assertFalse(target.exists())

    def test_unknown_files_and_git_tracked_artifacts_are_out_of_scope(self):
        # Given a file outside the product scope, or a tracked file in an ignored output directory.
        for name, staged in (("new-settings.toml", False), ("build/Generated.java", True)):
            with self.subTest(name=name):
                binding = prepare(self.root / str(staged), linked=False)
                path = binding.project / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("out of scope\n")
                if staged:
                    git(binding.project, "add", name)
                    path.unlink()

                # When capturing, then even a staged-only artifact blocks delivery.
                target = self.root / (str(staged) + "-snapshot")
                result = capture(binding, target)
                self.assertEqual("invalid", result["state"], result)
                self.assertTrue(result["inputs_intact"])
                self.assertFalse(result["in_scope"])
                self.assertFalse(target.exists())

    def test_links_and_unsafe_names_are_rejected_without_exporting_external_bytes(self):
        # Given unsafe entries in a product source directory.
        outside = self.root / "external.txt"
        outside.write_text("Private bytes outside the designated checkout\n")
        for kind in ("symbolic", "hard", "path"):
            with self.subTest(kind=kind):
                binding = prepare(self.root / kind, linked=False)
                path = binding.project / "src/main/java/desk/More.java"
                if kind == "symbolic":
                    path.symlink_to(outside)
                elif kind == "hard":
                    os.link(outside, path)
                else:
                    path.with_name("unsafe\nMore.java").write_text("unsafe path\n")

                # When capturing, then the evidence identifies a scope failure without disclosing paths or bytes.
                target = self.root / (kind + "-snapshot")
                result = capture(binding, target)
                self.assertEqual("invalid", result["state"], result)
                self.assertFalse(result["in_scope"])
                self.assertFalse(target.exists())
                self.assertNotIn(str(outside), repr(result))

    def test_missing_replaced_and_unrelated_checkout_evidence_is_unverified(self):
        # Given attempts with missing worktrees, swapped Git directories, redirected links, or unrelated HEADs.
        for kind in ("missing", "replaced", "redirected", "alternates", "unrelated"):
            with self.subTest(kind=kind):
                binding = prepare(self.root / kind, linked=kind == "redirected")
                project = binding.project
                if kind == "missing":
                    shutil.rmtree(project)
                elif kind == "replaced":
                    git_dir = project / ".git"
                    moved = git_dir.rename(project / ".git-original")
                    shutil.copytree(moved, git_dir)
                elif kind == "redirected":
                    (project / ".git").write_text("gitdir: ../repository/.git\n")
                elif kind == "alternates":
                    (project / ".git/objects/info/alternates").write_text("/outside/objects\n")
                else:
                    revision = git(project, "commit-tree", binding.tree, "-m", "Unrelated root").decode().strip()
                    git(project, "reset", "--hard", revision)

                # When capturing, then no available bytes can be graded without verified provenance.
                target = self.root / (kind + "-snapshot")
                result = capture(binding, target)
                self.assertEqual("unverified", result["state"], result)
                self.assertTrue(result["gaps"])
                self.assertIsNone(result["snapshot_sha256"])
                self.assertFalse(target.exists())

    def test_capture_preserves_an_existing_target(self):
        # Given an output path whose owner already wrote a sentinel.
        binding = prepare(self.root / "attempt", linked=False)
        target = self.root / "source"
        target.mkdir()
        (target / "sentinel").write_text("existing output\n")

        # When capturing to that path, then no anonymous tree is emitted or overwritten.
        result = capture(binding, target)
        self.assertEqual("unverified", result["state"], result)
        self.assertEqual(["sentinel"], [path.name for path in target.iterdir()])
