"""Bind a disposable checkout and capture its stopped worktree for grading."""

from dataclasses import dataclass
import hashlib
import os
from pathlib import Path
import shutil
import stat
import subprocess

from infrastructure.artifacts import copy_fixture
from infrastructure.delivery_project import digest, git, tree_hash
from infrastructure.git_input import UNSUPPORTED_HISTORY, check_filters, import_base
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
    wallet: bool = True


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


def _bind(project, primary, base, starter, *, linked, wallet):
    tree = git(project, "rev-parse", base + "^{tree}").decode().strip()
    top, git_dir, common_dir = _location(project)
    if top != project or common_dir != primary / ".git":
        raise ValueError("Prepared checkout differs from the designated location")
    directories = tuple(_directory_identity(path) for path in (project, git_dir, common_dir))
    routes = [common_dir / "config"]
    if linked:
        routes.extend([project / ".git", git_dir / "commondir", git_dir / "gitdir"])
    return Binding(project, base, tree, starter, git_dir, common_dir, directories,
                   tuple((path, _regular_file(path)) for path in routes), wallet)


def _prepare_git(root, source):
    path = Path(source["source"])
    if source["type"] != "git" or not path.is_absolute():
        raise ValueError("Git inputs require an absolute local source path")
    path = path.resolve()
    if path.is_dir() and root.is_relative_to(path):
        raise ValueError("A private checkout cannot be created inside its Git source")
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    project = root / "project"
    project.mkdir(mode=0o700)
    try:
        base = import_base(project, path, source["revision"])
        entries = _tree_entries(project, base)
        if not _safe_entries(entries):
            raise ValueError("The selected Git tree contains unsupported paths or file types")
        git(project, "read-tree", base)
        check_filters(project)
        git(project, "reset", "--hard", base)
        working, contents = _generic_worktree(project, entries)
        if working != entries:
            raise ValueError("The selected Git tree requires unsupported checkout transformations")
        starter = digest(_file_digests(contents))
        return _bind(project, project, base, starter, linked=False, wallet=False)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        shutil.rmtree(project)
        if isinstance(error, ValueError):
            raise
        raise ValueError("Could not prepare the selected local Git tree") from error


def prepare(root: Path, *, linked: bool = False, source: dict | None = None) -> Binding:
    """Prepare the Wallet starter or materialize an isolated local Git checkout."""
    root = root.resolve()
    if source is not None and source["source"] != "wallet-starter":
        if linked:
            raise ValueError("Local Git inputs require a primary checkout")
        return _prepare_git(root, source)

    primary = copy_fixture(STARTER, root / ("repository" if linked else "project"), STARTER_FILES)
    for name in STARTER_FILES:
        (primary / name).chmod(0o644)
    starter = tree_hash(primary)
    _start_repository(primary)
    base = git(primary, "rev-parse", "HEAD").decode().strip()
    project = root / "project"
    if linked:
        git(primary, "worktree", "add", "--quiet", "--detach", str(project), base)
    return _bind(project, primary, base, starter, linked=linked, wallet=True)


def _verify_binding(binding):
    paths = binding.project, binding.git_dir, binding.common_dir
    if tuple(_directory_identity(path) for path in paths) != binding.directories:
        raise ValueError("The prepared checkout directories changed")
    if any(_regular_file(path) != expected for path, expected in binding.routing_files):
        raise ValueError("The prepared checkout Git routing changed")
    for name in ("HEAD", "index"):
        _regular_file(binding.git_dir / name)
    _directory_identity(binding.common_dir / "objects")
    unsupported = ("commondir", "info/grafts", "shallow", "objects/info/alternates")
    if not binding.wallet:
        unsupported = UNSUPPORTED_HISTORY
    for name in unsupported:
        if os.path.lexists(binding.common_dir / name):
            raise ValueError("The prepared checkout object history changed")
    if not binding.wallet:
        for name in ("objects/info", "objects/pack"):
            _directory_identity(binding.common_dir / name)
        if any((binding.common_dir / "objects/pack").glob("*.promisor")):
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


def _read_worktree_file(path, info):
    data = path.read_bytes()
    mode = "100755" if info.st_mode & stat.S_IXUSR else "100644"
    oid = hashlib.sha1(f"blob {len(data)}\0".encode() + data, usedforsecurity=False).hexdigest()
    return (mode, oid), data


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
                entries[name], contents[name] = _read_worktree_file(path, info)
            else:
                entries[name] = "outside scope", ""
    return entries, contents


def _generic_worktree(project, tracked):
    untracked = git(project, "ls-files", "--others", "--exclude-standard", "-z")
    names = {name.removesuffix("/") for name in untracked.decode(errors="surrogateescape").split("\0") if name}
    entries, contents = {}, {}
    for name in names | set(tracked):
        if not _safe_path(name):
            entries[name] = "unsafe", ""
            continue
        path = project / name
        try:
            info = path.lstat()
        except (FileNotFoundError, NotADirectoryError):
            continue
        if path.parent.resolve(strict=True) != path.parent:
            entries[name] = "unsafe", ""
        elif stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
            entries[name], contents[name] = _read_worktree_file(path, info)
        elif not stat.S_ISDIR(info.st_mode) or name in names:
            entries[name] = "unsafe", ""
    return entries, contents


def _file_digests(contents):
    return {name: hashlib.sha256(data).hexdigest() for name, data in contents.items()}


def project_files(project: Path) -> dict[str, str]:
    """Return the content digests for eligible files in a generic checkout."""
    entries, contents = _generic_worktree(project, _index_entries(project))
    if not _safe_entries(entries):
        raise ValueError("The Git checkout contains unsupported paths or file types")
    return _file_digests(contents)


def _changed(before, after):
    return {name for name in before.keys() | after.keys() if before.get(name) != after.get(name)}


def _safe_entries(entries):
    return all(_safe_path(name) and mode in REGULAR_MODES for name, (mode, _) in entries.items())


def _scope(base, versions):
    intact = all(version.get(name) == base[name] for version in versions for name in SCOPE["immutable"])
    changed = set().union(*(_changed(base, version) for version in versions))
    safe = all(map(_safe_entries, versions))
    return intact, safe and all(name not in SCOPE["immutable"] and _editable(name) for name in changed)


def _export(target, contents, *, modes=None):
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
            output.chmod(0o755 if modes is not None and modes[name][0] == "100755" else 0o644)
        return tree_hash(target)
    except Exception:
        shutil.rmtree(target)
        raise


def capture(binding: Binding, target: Path) -> dict:
    """Export only a verified final source tree, with provenance evidence kept separately."""
    result = {"state": "unverified", "snapshot_sha256": None, "revision": None, "commits": None,
              "clean": None, "inputs_intact": None, "in_scope": None, "gaps": [],
              "changes": None, "staged": None, "unstaged": None, "untracked": None}
    if not binding.wallet:
        result["commit_details"] = None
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
        head = history[0] if history else base
        if binding.wallet:
            working, contents = _worktree(project)
        else:
            working, contents = _generic_worktree(project, base.keys() | head.keys() | index.keys())
            result["commit_details"] = [
                {"revision": commit, "message": git(project, "show", "-s", "--format=%B", commit)
                 .decode(errors="replace").rstrip("\n")}
                for commit in reversed(revisions)
            ]
    except (OSError, ValueError, subprocess.SubprocessError):
        result["gaps"].append("Could not verify the designated checkout, starter ancestry or stopped worktree")
        return result

    result.update(clean=index == working == head, staged=len(_changed(head, index)),
                  unstaged=len(index.keys() & _changed(index, working)), untracked=len(working.keys() - index.keys()),
                  changes={"added": len(working.keys() - base.keys()), "deleted": len(base.keys() - working.keys()),
                           "modified": len(base.keys() & working.keys() & _changed(base, working))})
    versions = [*history, index, working]
    intact, in_scope = (_scope(base, versions) if binding.wallet else (True, all(map(_safe_entries, versions))))
    result.update(inputs_intact=intact, in_scope=in_scope)
    if not intact:
        result["gaps"].append("Immutable Wallet inputs changed")
    if not in_scope:
        result["gaps"].append("Candidate includes unsafe or out-of-scope changes")
    if result["gaps"]:
        result["state"] = "invalid"
        return result

    try:
        snapshot = _export(target, contents, modes=None if binding.wallet else working)
    except OSError:
        result["gaps"].append("Could not write a new anonymous source snapshot")
        return result
    unchanged = snapshot == binding.starter if binding.wallet else working == base and not revisions
    result.update(state="unchanged" if unchanged else "delivered", snapshot_sha256=snapshot)
    return result
