"""Check the current Wallet task build independently of participant requests."""

import json
from pathlib import Path
import tempfile
import unittest

from infrastructure.experiment_task_runtime import dependency_digest, require_private_build


class TaskBuild(unittest.TestCase):
    def setUp(self):
        self.app = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.package = self.app / "node_modules" / "participant"
        self.package.mkdir(parents=True)
        self.entry = self.package / "client.js"
        self.entry.write_text("export const version = 1")
        (self.package / "package.json").write_text('{"version":"1"}')
        packages = {"node_modules/participant": {"version": "1"}, "node_modules/tool": {"dev": True}}
        (self.app / "package-lock.json").write_text(json.dumps({"packages": packages}))

    def test_dependency_changes_invalidate_an_inspected_runtime(self):
        # Given the same installed version and lockfile, a changed import must invalidate the plan.
        original = dependency_digest(self.app)
        self.entry.write_text("export const version = 2")
        self.assertNotEqual(original, dependency_digest(self.app))
        self.entry.unlink()
        self.entry.symlink_to(self.package / "package.json")
        with self.assertRaises(ValueError):
            dependency_digest(self.app)

    def test_dangling_optional_package_link_is_not_an_absent_package(self):
        packages = {"node_modules/optional": {"version": "1", "optional": True}}
        (self.app / "package-lock.json").write_text(json.dumps({"packages": packages}))
        dependency_digest(self.app)
        (self.package.parent / "optional").symlink_to(self.app / "missing")
        with self.assertRaises(ValueError):
            dependency_digest(self.app)

    def test_build_ancestry_blocks_shared_write_access(self):
        # A caller cannot safely bind a launcher under a directory writable by other users.
        require_private_build(self.package)
        self.package.parent.chmod(0o777)
        with self.assertRaisesRegex(ValueError, "owner"):
            require_private_build(self.package)
