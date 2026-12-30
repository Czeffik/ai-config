"""Bind the owner-selected Wallet v1 runner independently of the direct task workflow."""

import json
import os
from pathlib import Path
import stat

from domain.trials import digest
from infrastructure.artifacts import REPO, file_digest, fixture_file
from infrastructure.delivery_project import git, tree_hash


def require_private_build(path):
    if not path.is_absolute() or path.resolve() != path:
        raise ValueError("Use a canonical absolute Wallet build path")
    for entry in (path, *path.parents):
        facts = entry.lstat()
        sticky_root = (entry != path and facts.st_uid == 0 and facts.st_mode & stat.S_ISVTX)
        if facts.st_uid not in (0, os.getuid()) or (facts.st_mode & 0o022 and not sticky_root):
            raise ValueError("Use an owner-controlled pinned Wallet build and parent directories")


def dependency_digest(app):
    # The build pin covers the lockfile. Freeze actual production packages separately
    # because the installed optional binary depends on the operator's platform.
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
            raise ValueError("Wallet v1 dependencies differ from the pinned lockfile")
        observed[name] = tree_hash(package)
    return digest(observed)


# The matched task profiles require the five-role replacement protocol, including
# its private participant shim. An unconfigured preview can still show the matrix.
TASK_REVISION = "a781e5cc3975069743be91155b3d173c72fa4e6d"
TASK_BUILD = "82fda3af548946c77418666aa16c14b37bf273491392394443fba7a6c03cd17d"


def task_runtime():
    pin = {"revision": TASK_REVISION, "build_sha256": TASK_BUILD, "launcher": None}
    configured = os.environ.get("AI_CONFIG_WALLET_V1_ROOT")
    if not configured:
        return pin
    root = Path(configured)
    if not root.is_dir() or root == REPO:
        raise ValueError(f"Use a separate Wallet checkout pinned to {TASK_REVISION}")
    require_private_build(root)
    if git(root, "rev-parse", "--show-toplevel", "HEAD").decode().splitlines() != [str(root), TASK_REVISION]:
        raise ValueError(f"Use a canonical Wallet checkout pinned to {TASK_REVISION}")
    paths = ("bin/ai-runner", "ai-runner/package.json", "ai-runner/package-lock.json",
             "ai-runner/.nvmrc", "config/models.json")
    inputs = {path: file_digest(fixture_file(root, path)) for path in paths}
    app = root / "ai-runner"
    fixture_file(root, "ai-runner/dist/infrastructure/config/main.js")
    inputs["dist"] = tree_hash(app / "dist")
    launcher = root / "bin/ai-runner"
    if (digest(inputs) != TASK_BUILD or not os.access(launcher, os.X_OK)
            or not (app / "node_modules").is_dir() or (app / "node_modules").is_symlink()):
        raise ValueError("Build the pinned Wallet v1 runner in a clean, trusted checkout")
    for path in (launcher, app / "dist", root / "config/models.json"):
        require_private_build(path)
    return {**pin, "launcher": str(launcher), "dependencies_sha256": dependency_digest(app)}


def task_source(runtime, path):
    root = Path(runtime["launcher"]).parents[1] if runtime["launcher"] else REPO
    return git(root, "cat-file", "blob", f"{runtime['revision']}:{path}")
