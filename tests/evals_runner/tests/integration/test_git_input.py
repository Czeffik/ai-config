"""Exercise the local Git adapter with real disposable repositories and bundles."""

import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from infrastructure.comparison_project import capture, prepare, project_files
from infrastructure.delivery_project import digest, git, tree_hash


def revision(project):
    return git(project, "rev-parse", "HEAD").decode().strip()


def source(path, ref="main"):
    return {"name": "project", "type": "git", "source": str(path), "revision": ref}


class GitInput(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.repository = self.root / "original"
        self.repository.mkdir()
        git(self.repository, "init", "--quiet", "--template=", "--object-format=sha1", "-b", "main")
        (self.repository / "greeting.sh").write_text("#!/bin/sh\necho predecessor\n")
        (self.repository / "greeting.sh").chmod(0o755)
        self.predecessor = self.commit(self.repository, "Start public history")
        (self.repository / ".gitignore").write_text("scratch/\n")
        (self.repository / "greeting.sh").write_text("#!/bin/sh\necho base\n")
        (self.repository / "remove.txt").write_text("This belongs to the starter\n")
        self.base = self.commit(self.repository, "Select this base")
        git(self.repository, "tag", "-am", "Public base", "starter", self.base)
        git(self.repository, "switch", "-qc", "reference")
        (self.repository / "reference.txt").write_text("Later reference solution\n")
        self.reference = self.commit(self.repository, "Later reference")

    @staticmethod
    def commit(project, message):
        git(project, "add", "--all")
        git(project, "commit", "-qm", message)
        return revision(project)

    def test_selected_repository_or_bundle_exposes_exactly_the_reachable_objects(self):
        # Given equivalent local repository and bundle data, plus host-only config and dirty files.
        bundle = self.root / "input.bundle"
        git(self.repository, "pack-refs", "--all")
        git(self.repository, "bundle", "create", str(bundle), "--all")
        hook = self.repository / ".git/hooks/post-checkout"
        hook.parent.mkdir()
        hook.write_text("#!/bin/sh\nexit 1\n")
        hook.chmod(0o755)
        git(self.repository, "config", "core.hooksPath", str(hook.parent))
        git(self.repository, "remote", "add", "private", "https://example.invalid/private")
        git(self.repository, "config", "user.name", "Original author")
        (self.repository / "dirty.txt").write_text("Never part of the selected base\n")
        original_config = (self.repository / ".git/config").read_bytes()
        expected = {line.split()[0] for line in git(self.repository, "rev-list", "--objects", self.base).splitlines()}

        for label, path, ref in (("repository", self.repository, "starter"), ("bundle", bundle, "main")):
            with self.subTest(kind=label):
                # When preparing a private checkout from the selected revision.
                binding = prepare(self.root / label, source=source(path, ref))
                project = binding.project

                # Then only the selected ancestry and intended working files are present.
                self.assertFalse(binding.wallet)
                self.assertEqual(self.base, binding.base)
                self.assertEqual(self.predecessor, git(project, "rev-parse", "HEAD^1").decode().strip())
                self.assertEqual(git(self.repository, "rev-parse", f"{self.base}^{{tree}}").decode().strip(), binding.tree)
                self.assertEqual(b"refs/heads/main\n", git(project, "symbolic-ref", "HEAD"))
                self.assertEqual(b"refs/heads/main\n", git(project, "for-each-ref", "--format=%(refname)"))
                self.assertEqual(b"", git(project, "remote"))
                self.assertFalse((project / ".git/hooks/post-checkout").exists())
                self.assertFalse((project / ".git/objects/info/alternates").exists())
                actual = set(git(project, "cat-file", "--batch-all-objects", "--batch-check=%(objectname)").splitlines())
                self.assertEqual(expected, actual)
                with self.assertRaises(subprocess.CalledProcessError):
                    git(project, "cat-file", "-e", self.reference)
                self.assertFalse((project / "reference.txt").exists())
                self.assertFalse((project / "dirty.txt").exists())
                self.assertTrue(os.access(project / "greeting.sh", os.X_OK))
                self.assertEqual({".gitignore", "greeting.sh", "remove.txt"}, project_files(project).keys())
                self.assertEqual(binding.starter, digest(project_files(project)))

        # And materialization left the original checkout and configuration unchanged.
        self.assertEqual(self.reference, revision(self.repository))
        self.assertEqual(b"reference\n", git(self.repository, "branch", "--show-current"))
        self.assertEqual("Never part of the selected base\n", (self.repository / "dirty.txt").read_text())
        self.assertEqual(original_config, (self.repository / ".git/config").read_bytes())

    def test_captures_every_new_commit_in_order_and_prepares_an_independent_attempt(self):
        # Given two fresh attempts at the same starter with one and four new commits respectively.
        for count in (1, 4):
            with self.subTest(count=count):
                binding = prepare(self.root / f"attempt-{count}", source=source(self.repository))
                project = binding.project
                self.assertEqual(self.base, revision(project))
                self.assertFalse((project / "notes.md").exists())
                expected = []
                for step in range(1, count + 1):
                    (project / "notes.md").write_text(f"note {step}\n")
                    message = f"Document step {step}"
                    expected.append({"revision": self.commit(project, message), "message": message})

                # When capturing the delivered tree.
                target = self.root / f"snapshot-{count}"
                result = capture(binding, target)

                # Then history covers only the selected base-to-result range, in chronological order.
                self.assertEqual("delivered", result["state"], result)
                self.assertTrue(result["clean"])
                self.assertEqual(count, result["commits"])
                self.assertEqual(expected, result["commit_details"])
                self.assertEqual(f"note {count}\n", (target / "notes.md").read_text())
                self.assertTrue(os.access(target / "greeting.sh", os.X_OK))
                self.assertEqual(result["snapshot_sha256"], tree_hash(target))

    def test_dirty_capture_preserves_final_eligible_files_and_reports_each_change(self):
        # Given a staged edit, another working edit, a deletion and new untracked files.
        binding = prepare(self.root / "attempt", source=source(self.repository, "main"))
        project = binding.project
        (project / "greeting.sh").write_text("#!/bin/sh\necho staged\n")
        git(project, "add", "greeting.sh")
        (project / "greeting.sh").write_text("#!/bin/sh\necho working\n")
        (project / "remove.txt").unlink()
        (project / "new.py").write_text("print('new')\n")
        (project / "scratch").mkdir()
        (project / "scratch/usage.json").write_text("Ignored output\n")

        # When capturing the stopped attempt.
        target = self.root / "snapshot"
        result = capture(binding, target)

        # Then final eligible bytes are available and the clean delivery evidence is false.
        self.assertEqual("delivered", result["state"], result)
        self.assertFalse(result["clean"])
        self.assertEqual(0, result["commits"])
        self.assertEqual([], result["commit_details"])
        self.assertEqual((1, 2, 1), (result["staged"], result["unstaged"], result["untracked"]))
        self.assertEqual({"added": 1, "deleted": 1, "modified": 1}, result["changes"])
        self.assertEqual("#!/bin/sh\necho working\n", (target / "greeting.sh").read_text())
        self.assertEqual("print('new')\n", (target / "new.py").read_text())
        self.assertFalse((target / "remove.txt").exists())
        self.assertFalse((target / "scratch").exists())

    def test_unavailable_revision_and_unsafe_source_features_fail_without_a_checkout(self):
        # Given missing revisions, alternate stores, shallow history, and a symlink in the starter.
        with self.assertRaises(ValueError):
            prepare(self.root / "missing", source=source(self.repository, "does-not-exist"))
        self.assertFalse((self.root / "missing/project").exists())
        alternate = self.repository / ".git/objects/info/alternates"
        alternate.write_text(str(self.root / "other-objects") + "\n")
        with self.assertRaises(ValueError):
            prepare(self.root / "alternate", source=source(self.repository))
        self.assertFalse((self.root / "alternate/project").exists())
        alternate.unlink()
        shallow = self.repository / ".git/shallow"
        shallow.write_text(self.base + "\n")
        with self.assertRaises(ValueError):
            prepare(self.root / "shallow", source=source(self.repository))
        self.assertFalse((self.root / "shallow/project").exists())
        shallow.unlink()
        (self.repository / "input-link").symlink_to(self.root / "external")
        linked_base = self.commit(self.repository, "Add a symlink")
        with self.assertRaises(ValueError):
            prepare(self.root / "symlink", source=source(self.repository, linked_base))
        self.assertFalse((self.root / "symlink/project").exists())

    def test_thin_bundles_and_linked_participant_checkouts_are_rejected(self):
        # Given an incremental bundle with an external prerequisite and a requested linked attempt.
        bundle = self.root / "thin.bundle"
        git(self.repository, "bundle", "create", str(bundle), self.base + "..reference")

        # When preparing either unsupported input, then no project is materialized.
        with self.assertRaises(ValueError):
            prepare(self.root / "thin", source=source(bundle, "reference"))
        with self.assertRaises(ValueError):
            prepare(self.root / "linked", linked=True, source=source(self.repository))
        self.assertFalse((self.root / "thin/project").exists())
        self.assertFalse((self.root / "linked/project").exists())

    def test_selected_tree_requiring_checkout_filters_is_rejected(self):
        # Given a ref that relies on a filter and the original source's external helper.
        helper = self.root / "filter"
        marker = self.root / "filter-ran"
        helper.write_text(f"#!/bin/sh\ntouch '{marker}'\ncat\n")
        helper.chmod(0o755)
        git(self.repository, "config", "filter.local.smudge", str(helper))
        (self.repository / ".gitattributes").write_text("*.txt filter=local\n")
        filtered = self.commit(self.repository, "Declare local checkout filter")

        # When preparing, then the feature is reported and the source helper never runs.
        with self.assertRaisesRegex(ValueError, "checkout filters"):
            prepare(self.root / "filtered", source=source(self.repository, filtered))
        self.assertFalse(marker.exists())
        self.assertFalse((self.root / "filtered/project").exists())

    def test_missing_base_or_alternate_in_stopped_checkout_is_unverified(self):
        # Given a correctly prepared checkout with invalidated provenance after dispatch.
        for kind in ("missing", "alternate"):
            with self.subTest(kind=kind):
                binding = prepare(self.root / f"attempt-{kind}", source=source(self.repository))
                if kind == "missing":
                    for pack_file in (binding.git_dir / "objects/pack").iterdir():
                        pack_file.unlink()
                else:
                    (binding.git_dir / "objects/info/alternates").write_text(str(self.repository / ".git/objects"))

                # When capturing, then no material is eligible for grading.
                target = self.root / f"snapshot-{kind}"
                result = capture(binding, target)
                self.assertEqual("unverified", result["state"], result)
                self.assertIsNone(result["snapshot_sha256"])
                self.assertFalse(target.exists())
