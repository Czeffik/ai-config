"""Inspect the current Wallet task launcher without contacting a client."""

from functools import lru_cache
import json
import os
from pathlib import Path
import pwd
import shutil
import stat
import subprocess
import tempfile

from domain.trials import digest
from infrastructure.artifacts import REPO, file_digest, fixture_file
from infrastructure.delivery_checks import resolve_image
from infrastructure.delivery_project import git, tree_hash


TASK_DOCKER_BINARIES = (Path("/usr/local/bin/docker"), Path("/usr/bin/docker"))
TASK_DOCKER_SOCKET = Path("/var/run/docker.sock")

SOURCE_INPUTS = (
    "bin/ai-runner", "bin/ai-runner-task", "ai-runner/src", "ai-runner/.nvmrc",
    "ai-runner/tsconfig.json", "ai-runner/tsconfig.build.json", "ai-runner/package.json",
    "ai-runner/package-lock.json", "ai-runner/scripts/task-helper-build.mjs",
    "ai-runner/tests/fixtures/project-offline.mjs", "config/models.json",
)


def require_private_build(path):
    if not path.is_absolute() or path.resolve() != path:
        raise ValueError("Use a canonical absolute Wallet build path")
    for entry in (path, *path.parents):
        facts = entry.lstat()
        sticky_root = (entry != path and facts.st_uid == 0 and facts.st_mode & stat.S_ISVTX)
        if facts.st_uid not in (0, os.getuid()) or (facts.st_mode & 0o022 and not sticky_root):
            raise ValueError("Use an owner-controlled Wallet build and parent directories")


def dependency_digest(app):
    # The lockfile describes versions. Measure the installed content including the
    # optional native client for this platform separately from compiled application files.
    packages = json.loads((app / "package-lock.json").read_text())["packages"]
    observed = {}
    for name, spec in packages.items():
        if not name or spec.get("dev"):
            continue
        package = app / name
        if spec.get("optional") and not os.path.lexists(package):
            continue
        require_private_build(package)
        manifest = fixture_file(package, "package.json")
        if json.loads(manifest.read_text()).get("version") != spec["version"]:
            raise ValueError("Wallet task dependencies differ from the current lockfile")
        observed[name] = tree_hash(package)
    return digest(observed)


def task_env(node, *, home=None):
    """The launcher sees only the selected Node, trusted tool paths and the intended home."""
    env = {"PATH": os.pathsep.join((str(Path(node).parent), "/usr/bin", "/bin")),
           "HOME": str(Path.home() if home is None else home)}
    if "TMPDIR" in os.environ:
        env["TMPDIR"] = os.environ["TMPDIR"]
    return env


@lru_cache(maxsize=4)
def _verify_build(app, node, build_sha256, *_input_fingerprints):
    # The helper receipt fingerprints the compiled files. A clean rebuild into a
    # disposable destination also checks that those files came from this source.
    # Cache only while the launcher, source, Node, compiler and dependencies are unchanged.
    with tempfile.TemporaryDirectory(prefix="wallet-build-") as temp:
        result = subprocess.run(
            [node, str(app / "node_modules/typescript/bin/tsc"), "-p", str(app / "tsconfig.build.json"),
             "--outDir", temp], env=task_env(node, home=temp), cwd=app,
            stdin=subprocess.DEVNULL, capture_output=True, timeout=60,
        )
        if result.returncode or tree_hash(Path(temp)) != build_sha256:
            raise ValueError("Build the current Wallet task launcher from the inspected checkout")


def _verify_working_sources(inventory):
    # Index hints can hide working changes from status. Hash the raw files the
    # launcher and compiler will actually read, independently of the index.
    paths, blobs = [], []
    for entry in inventory.rstrip(b"\0").split(b"\0"):
        metadata, name = entry.split(b"\t", 1)
        mode, _, blob = metadata.split()
        if mode not in (b"100644", b"100755"):
            raise ValueError("Wallet task source inputs must be regular files")
        path = os.fsdecode(name)
        fixture_file(REPO, path)
        paths.append(path)
        blobs.append(blob)
    if git(REPO, "hash-object", "--no-filters", "--", *paths).splitlines() != blobs:
        raise ValueError("Working Wallet task source inputs must match the inspected checkout HEAD")


def task_runtime():
    revision = git(REPO, "rev-parse", "HEAD").decode().strip()
    app = REPO / "ai-runner"
    inventory = git(REPO, "ls-tree", "-r", "-z", revision, "--", *SOURCE_INPUTS)
    source_sha256 = digest(inventory.decode())
    pin = {"revision": revision, "source_sha256": source_sha256, "launcher": None}
    entry = app / "dist/infrastructure/config/main.js"
    node = shutil.which("node")
    if not node or not entry.is_file():
        return pin
    node = Path(node).resolve()
    require_private_build(node)
    version = task_source(pin, "ai-runner/.nvmrc").decode().strip()
    if subprocess.check_output([node, "-v"], env=task_env(node), text=True, timeout=10).strip() != "v" + version:
        return pin
    if git(REPO, "status", "--porcelain", "--untracked-files=all", "--", *SOURCE_INPUTS):
        raise ValueError("Use the Wallet task launcher built from clean inputs at the inspected checkout HEAD")
    _verify_working_sources(inventory)
    launcher = fixture_file(REPO, "bin/ai-runner")
    compiler = app / "node_modules/typescript"
    for path in (launcher, app / "dist", compiler):
        require_private_build(path)
    if not os.access(launcher, os.X_OK):
        raise ValueError("The Wallet task launcher must be executable")
    for name in ("task-helper.bind", "task-helper.manifest"):
        fixture_file(app / "dist", name)
    launcher_sha256 = file_digest(launcher)
    build_sha256 = tree_hash(app / "dist", exclude=("task-helper.bind", "task-helper.manifest"))
    dependencies_sha256 = dependency_digest(app)
    node_sha256 = file_digest(node)
    _verify_build(app, str(node), build_sha256, launcher_sha256, source_sha256, dependencies_sha256,
                  node_sha256, tree_hash(compiler))
    return {**pin, "launcher": str(launcher), "launcher_sha256": launcher_sha256,
            "build_sha256": build_sha256, "node": str(node),
            "node_sha256": node_sha256, "node_version": version, "dependencies_sha256": dependencies_sha256}


def resolve_task_image(image):
    # Match the runner gate's fixed local Docker discovery instead of the grader's
    # selected context. A disposable HOME does not change the account socket.
    account = Path(pwd.getpwuid(os.getuid()).pw_dir)
    executable = next((path for path in TASK_DOCKER_BINARIES if path.exists()), None)
    sockets = (TASK_DOCKER_SOCKET, account / ".docker/run/docker.sock")
    socket = next((path for path in sockets if path.exists()), None)
    if executable is None or socket is None or not socket.is_socket():
        raise ValueError("Current task checks require the runner's trusted Docker CLI and local Unix socket")
    with tempfile.TemporaryDirectory(prefix="wallet-task-docker-") as config:
        command = ["/usr/bin/env", "-i", f"HOME={config}", "PATH=/usr/bin:/bin",
                   str(executable), "--host", f"unix://{socket}", "--config", config]
        return resolve_image(image, docker=command)


def task_source(runtime, path):
    return git(REPO, "cat-file", "blob", f"{runtime['revision']}:{path}")
