"""Bind a disposable Wallet checkout and capture its stopped worktree for grading."""

from dataclasses import dataclass
import hashlib
import os
from pathlib import Path
import shutil
import stat
import subprocess

from infrastructure.artifacts import copy_fixture
from infrastructure.delivery_project import git, tree_hash
from infrastructure.java_delivery import STARTER, STARTER_FILES


SCOPE = {
    "immutable": ["TASK.md", "src/test/java/PublicChecks.java"],
    "editable": ["README.md"],
    "java_roots": ["src/main/java", "src/test/java"],
    "ignored_root_directories": ["build", "out", "target", "__pycache__", ".gradle", ".idea", ".codex",
                                 ".agents", ".ai-runner", "logs", "private"],
    "ignored_files": [".DS_Store", ".env", "usage.json", "transcript.jsonl"],
    "ignored_suffixes": [".class", ".jar", ".log", ".db", ".sqlite", ".sqlite3"],
}
REGULAR_MODES = {"100644", "100755"}


@dataclass(frozen=True)
class Binding:
    project: Path
    base: str
    tree: str
    starter: str
    git_dir: Path
    common_dir: Path
    directories: tuple[tuple[int, int], ...]
    routing_files: tuple[tuple[Path, bytes], ...]


def _directory_identity(path):
    info = path.stat()
    if path.resolve(strict=True) != path or not stat.S_ISDIR(info.st_mode):
        raise ValueError("The prepared checkout directories changed")
    return info.st_dev, info.st_ino


def _regular_file(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError("The checkout metadata requires a regular file")
    return path.read_bytes()


def _location(project):
    return tuple(Path(path) for path in git(
        project, "rev-parse", "--path-format=absolute", "--show-toplevel", "--absolute-git-dir", "--git-common-dir"
    ).decode().splitlines())


def _start_repository(project):
    git(project, "init", "--quiet", "--template=", "--object-format=sha1", "-b", "main")
    git(project, "-c", "core.autocrlf=false", "add", "--all")
    env = {"PATH": os.environ["PATH"], "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
           "GIT_AUTHOR_DATE": "2000-01-01T00:00:00+00:00", "GIT_COMMITTER_DATE": "2000-01-01T00:00:00+00:00"}
    subprocess.check_output(
        ["git", "-c", "core.hooksPath=/dev/null", "-c", "user.name=Wallet Evaluation",
         "-c", "user.email=eval@example.invalid", "commit", "--quiet", "--no-gpg-sign", "-m", "Start Wallet exercise"],
        cwd=project, env=env, stderr=subprocess.PIPE, timeout=30,
    )


def prepare(root: Path, *, linked: bool) -> Binding:
    """Prepare the same fixed starter commit in a primary or designated linked checkout."""
    root = root.resolve()
    primary = copy_fixture(STARTER, root / ("repository" if linked else "project"), STARTER_FILES)
    for name in STARTER_FILES:
        (primary / name).chmod(0o644)
    starter = tree_hash(primary)
    _start_repository(primary)
    base = git(primary, "rev-parse", "HEAD").decode().strip()
    tree = git(primary, "rev-parse", "HEAD^{tree}").decode().strip()
    project = root / "project"
    if linked:
        git(primary, "worktree", "add", "--quiet", "--detach", str(project), base)
    top, git_dir, common_dir = _location(project)
    if top != project or common_dir != primary / ".git":
        raise ValueError("Prepared checkout differs from the designated location")
    directories = tuple(_directory_identity(path) for path in (project, git_dir, common_dir))
    routes = [common_dir / "config"]
    if linked:
        routes.extend([project / ".git", git_dir / "commondir", git_dir / "gitdir"])
    return Binding(project, base, tree, starter, git_dir, common_dir, directories,
                   tuple((path, _regular_file(path)) for path in routes))


def _verify_binding(binding):
    paths = binding.project, binding.git_dir, binding.common_dir
    if tuple(_directory_identity(path) for path in paths) != binding.directories:
        raise ValueError("The prepared checkout directories changed")
    if any(_regular_file(path) != expected for path, expected in binding.routing_files):
        raise ValueError("The prepared checkout Git routing changed")
    for name in ("HEAD", "index"):
        _regular_file(binding.git_dir / name)
    _directory_identity(binding.common_dir / "objects")
    for name in ("commondir", "info/grafts", "shallow", "objects/info/alternates"):
        if os.path.lexists(binding.common_dir / name):
            raise ValueError("The prepared checkout object history changed")
    if _location(binding.project) != paths:
        raise ValueError("Git no longer identifies the designated checkout")
    if git(binding.project, "rev-parse", binding.base + "^{tree}").decode().strip() != binding.tree:
        raise ValueError("The prepared starter Git tree changed")


def _tree_entries(project, revision):
    entries = {}
    for row in git(project, "ls-tree", "-rz", revision).decode(errors="surrogateescape").split("\0"):
        if row:
            header, name = row.split("\t", 1)
            mode, _, oid = header.split()
            entries[name] = mode, oid
    return entries


def _index_entries(project):
    entries = {}
    for row in git(project, "ls-files", "--stage", "-z").decode(errors="surrogateescape").split("\0"):
        if row:
            header, name = row.split("\t", 1)
            mode, oid, stage = header.split()
            if stage != "0":
                raise ValueError("The designated checkout has unresolved index entries")
            entries[name] = mode, oid
    return entries


def _safe_path(name):
    return all(part and part.isprintable() and "\\" not in part and part.lower() not in {".", "..", ".git"}
               for part in name.split("/"))


def _editable(name):
    return name in SCOPE["editable"] or (
        name.endswith(".java") and any(name.startswith(root + "/") for root in SCOPE["java_roots"])
        and not any(part.startswith(".") for part in name.split("/"))
    )


def _ignored(path, is_directory):
    if is_directory:
        return len(path.parts) == 1 and path.name in SCOPE["ignored_root_directories"]
    return path.name in SCOPE["ignored_files"] or path.suffix in SCOPE["ignored_suffixes"]


def _worktree(project):
    """Read final regular files directly, including eligible files Git has not added."""
    entries, contents = {}, {}
    directories = [project]
    while directories:
        for path in directories.pop().iterdir():
            if path == project / ".git":
                continue
            name = path.relative_to(project).as_posix()
            info = path.lstat()
            is_directory = stat.S_ISDIR(info.st_mode)
            is_file = stat.S_ISREG(info.st_mode) and info.st_nlink == 1
            if not _safe_path(name) or not (is_directory or is_file):
                entries[name] = "unsafe", ""
            elif _ignored(path.relative_to(project), is_directory):
                continue
            elif is_directory:
                directories.append(path)
            elif name in SCOPE["immutable"] or _editable(name):
                data = path.read_bytes()
                mode = "100755" if info.st_mode & stat.S_IXUSR else "100644"
                oid = hashlib.sha1(f"blob {len(data)}\0".encode() + data, usedforsecurity=False).hexdigest()
                entries[name] = mode, oid
                contents[name] = data
            else:
                entries[name] = "outside scope", ""
    return entries, contents


def _changed(before, after):
    return {name for name in before.keys() | after.keys() if before.get(name) != after.get(name)}


def _scope(base, versions):
    intact = all(version.get(name) == base[name] for version in versions for name in SCOPE["immutable"])
    changed = set().union(*(_changed(base, version) for version in versions))
    safe = all(_safe_path(name) and mode in REGULAR_MODES
               for version in versions for name, (mode, _) in version.items())
    return intact, safe and all(name not in SCOPE["immutable"] and _editable(name) for name in changed)


def _export(target, contents):
    target.mkdir()
    try:
        target.chmod(0o755)
        for name, data in contents.items():
            output = target / name
            for directory in reversed(output.relative_to(target).parents[:-1]):
                path = target / directory
                path.mkdir(exist_ok=True)
                path.chmod(0o755)
            output.write_bytes(data)
            output.chmod(0o644)
        return tree_hash(target)
    except Exception:
        shutil.rmtree(target)
        raise


def capture(binding: Binding, target: Path) -> dict:
    """Export only a verified final source tree, with provenance evidence kept separately."""
    result = {"state": "unverified", "snapshot_sha256": None, "revision": None, "commits": None,
              "clean": None, "inputs_intact": None, "in_scope": None, "gaps": [],
              "changes": None, "staged": None, "unstaged": None, "untracked": None}
    project = binding.project
    try:
        _verify_binding(binding)
        revision = git(project, "rev-parse", "--verify", "HEAD^{commit}").decode().strip()
        result["revision"] = revision
        git(project, "merge-base", "--is-ancestor", binding.base, revision)
        revisions = git(project, "rev-list", "--topo-order", f"{binding.base}..{revision}").decode().splitlines()
        result["commits"] = len(revisions)
        base = _tree_entries(project, binding.base)
        history = [_tree_entries(project, commit) for commit in revisions]
        index = _index_entries(project)
        working, contents = _worktree(project)
    except (OSError, ValueError, subprocess.SubprocessError):
        result["gaps"].append("Could not verify the designated checkout, starter ancestry or stopped worktree")
        return result

    head = history[0] if history else base
    result.update(clean=index == working == head, staged=len(_changed(head, index)),
                  unstaged=len(index.keys() & _changed(index, working)), untracked=len(working.keys() - index.keys()),
                  changes={"added": len(working.keys() - base.keys()), "deleted": len(base.keys() - working.keys()),
                           "modified": len(base.keys() & working.keys() & _changed(base, working))})
    intact, in_scope = _scope(base, [*history, index, working])
    result.update(inputs_intact=intact, in_scope=in_scope)
    if not intact:
        result["gaps"].append("Immutable Wallet inputs changed")
    if not in_scope:
        result["gaps"].append("Candidate includes unsafe or out-of-scope changes")
    if result["gaps"]:
        result["state"] = "invalid"
        return result

    try:
        snapshot = _export(target, contents)
    except OSError:
        result["gaps"].append("Could not write a new anonymous source snapshot")
        return result
    result.update(state="unchanged" if snapshot == binding.starter else "delivered", snapshot_sha256=snapshot)
    return result
