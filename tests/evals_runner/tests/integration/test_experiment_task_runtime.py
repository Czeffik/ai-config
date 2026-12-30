"""Check the current Wallet task build independently of participant requests."""

import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from infrastructure import experiment_task_runtime
from infrastructure.artifacts import file_digest
from infrastructure.delivery_project import git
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


class TaskSource(unittest.TestCase):
    def test_hidden_working_source_changes_cannot_pass_runtime_preflight(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        app = root / "ai-runner"
        files = {
            "bin/ai-runner": "#!/bin/sh\nexit 0\n",
            "ai-runner/.nvmrc": "26.15.1\n",
            "ai-runner/package-lock.json": '{"packages": {}}',
            "ai-runner/tests/fixtures/project-offline.mjs": "export {};\n",
            "ai-runner/src/main.ts": "export {};\n",
            ".gitignore": "/ai-runner/dist/\n/ai-runner/node_modules/\n/node\n",
        }
        for name, content in files.items():
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content)
        launcher = root / "bin/ai-runner"
        launcher.chmod(0o700)
        git(root, "init", "--quiet", "--template=")
        git(root, "add", "--all")
        git(root, "commit", "--quiet", "--no-gpg-sign", "-m", "Prepare the Wallet runtime fixture")
        for name in ("infrastructure/config/main.js", "task-helper.bind", "task-helper.manifest"):
            path = app / "dist" / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.touch()
        (app / "node_modules/typescript").mkdir(parents=True)
        node = root / "node"
        node.write_text("#!/bin/sh\nprintf 'v26.15.1\\n'\n")
        node.chmod(0o700)

        with (
            patch.object(experiment_task_runtime, "REPO", root),
            patch.object(experiment_task_runtime.shutil, "which", return_value=str(node)),
            patch.object(experiment_task_runtime, "_verify_build"),
        ):
            baseline = experiment_task_runtime.task_runtime()
            for name in ("bin/ai-runner", "ai-runner/tests/fixtures/project-offline.mjs", "ai-runner/src/main.ts"):
                with self.subTest(name=name):
                    git(root, "update-index", "--assume-unchanged", "--", name)
                    (root / name).write_text(files[name] + "# hidden edit\n")
                    self.assertEqual(b"", git(root, "status", "--porcelain", "--untracked-files=all"))
                    with self.assertRaisesRegex(ValueError, "match the inspected checkout HEAD"):
                        experiment_task_runtime.task_runtime()
                    (root / name).write_text(files[name])
            self.assertEqual(file_digest(launcher), baseline["launcher_sha256"])
            self.assertEqual(baseline, experiment_task_runtime.task_runtime())


class TaskCheckerEndpoint(unittest.TestCase):
    def test_task_preflight_uses_the_runner_account_socket_and_ignores_docker_context(self):
        image = "sha256:" + "a" * 64
        with tempfile.TemporaryDirectory() as name:
            root = Path(name).resolve()
            executable = root / "docker"
            executable.touch(mode=0o700)
            account_socket = root / ".docker/run/docker.sock"
            account_socket.parent.mkdir(parents=True)
            account_socket.touch()
            with (
                patch.object(experiment_task_runtime, "TASK_DOCKER_BINARIES", (executable,)),
                patch.object(experiment_task_runtime, "TASK_DOCKER_SOCKET", root / "missing.sock"),
                patch.object(experiment_task_runtime.pwd, "getpwuid", return_value=SimpleNamespace(pw_dir=str(root))),
                patch.object(Path, "is_socket", return_value=True),
                patch.object(experiment_task_runtime, "resolve_image", return_value=image) as inspect,
                patch.dict("os.environ", {"HOME": str(root / "disposable"), "DOCKER_HOST": "unix:///other.sock"}),
            ):
                self.assertEqual(image, experiment_task_runtime.resolve_task_image(image))
            args = inspect.call_args.kwargs["docker"]
            self.assertEqual(["/usr/bin/env", "-i"], args[:2])
            self.assertEqual([str(executable), "--host", f"unix://{account_socket}"], args[4:7])

    def test_task_preflight_rejects_a_non_socket_at_the_primary_runner_path(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            executable, endpoint = root / "docker", root / "docker.sock"
            executable.touch(mode=0o700)
            endpoint.write_text("invalid socket")
            with (
                patch.object(experiment_task_runtime, "TASK_DOCKER_BINARIES", (executable,)),
                patch.object(experiment_task_runtime, "TASK_DOCKER_SOCKET", endpoint),
                patch.object(experiment_task_runtime, "resolve_image") as inspect,
            ):
                with self.assertRaisesRegex(ValueError, "trusted Docker CLI and local Unix socket"):
                    experiment_task_runtime.resolve_task_image("sha256:" + "a" * 64)
                inspect.assert_not_called()
