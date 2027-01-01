"""Import only the selected ancestry of a local repository or Git bundle."""

import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile


OID = re.compile(rb"[0-9a-f]{40}")
UNSUPPORTED_HISTORY = ("commondir", "shallow", "info/grafts", "objects/info/alternates",
                       "objects/info/http-alternates", "refs/replace")


def _git(directory, *args, objects=None, stdin=None, stdout=subprocess.PIPE, input=None):
    env = {"PATH": os.environ["PATH"], "LC_ALL": "C", "GIT_CONFIG_NOSYSTEM": "1",
           "GIT_CONFIG_GLOBAL": os.devnull, "GIT_NO_REPLACE_OBJECTS": "1",
           "GIT_NO_LAZY_FETCH": "1", "GIT_ALLOW_PROTOCOL": "", "GIT_TERMINAL_PROMPT": "0"}
    if objects is not None:
        env["GIT_OBJECT_DIRECTORY"] = str(objects)
    return subprocess.run(
        ["git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false",
         "-c", "core.commitGraph=false", *args], cwd=directory, env=env, stdin=stdin,
        input=input, stdout=stdout, stderr=subprocess.PIPE, check=True, timeout=30,
    ).stdout


def _read_regular(path):
    if not stat.S_ISREG(path.lstat().st_mode):
        raise ValueError("The Git source has unsupported routing metadata")
    return path.read_bytes()


def _copy_refs(source, destination):
    if not stat.S_ISDIR(source.lstat().st_mode):
        raise ValueError("The Git source has unsupported reference storage")
    destination.mkdir(exist_ok=True)
    for path in source.iterdir():
        if path.name.endswith(".lock"):
            continue
        target = destination / path.name
        if stat.S_ISDIR(path.lstat().st_mode):
            _copy_refs(path, target)
        else:
            target.write_bytes(_read_regular(path))


def _repository_view(source, scratch):
    metadata = source / ".git" if os.path.lexists(source / ".git") else source
    objects = metadata / "objects"
    if any(not stat.S_ISDIR(path.lstat().st_mode) for path in (metadata, objects)):
        raise ValueError("Use a regular local Git repository or a complete Git bundle")
    if any(os.path.lexists(metadata / name) for name in UNSUPPORTED_HISTORY):
        raise ValueError("The Git source uses unsupported shared or rewritten history")
    for directory in (objects / "info", objects / "pack"):
        if not stat.S_ISDIR(directory.lstat().st_mode):
            raise ValueError("The Git source uses redirected object storage")
    if any((objects / "pack").glob("*.promisor")):
        raise ValueError("The Git source uses a partial object store")

    config = metadata / "config"
    _read_regular(config)
    values = _git(scratch, "config", "--file", config, "--no-includes", "--null", "--list")
    if any(row.startswith(b"extensions.") for row in values.split(b"\0")):
        raise ValueError("The Git source uses unsupported repository extensions")

    # Resolve refs and read objects through our own Git config. Source worktree, config,
    # reflogs and helpers remain outside the import, even during revision resolution.
    (scratch / "HEAD").write_bytes(_read_regular(metadata / "HEAD"))
    _copy_refs(metadata / "refs", scratch / "refs")
    packed = metadata / "packed-refs"
    if os.path.lexists(packed):
        refs = _read_regular(packed)
        if any(row.partition(b" ")[2].startswith(b"refs/replace/") for row in refs.splitlines()):
            raise ValueError("The Git source uses unsupported rewritten history")
        (scratch / "packed-refs").write_bytes(refs)
    return objects


def _unbundle(source, scratch):
    # An empty repository requires a complete bundle, with no external prerequisites.
    advertised = _git(scratch, "bundle", "unbundle", source)
    for row in advertised.splitlines():
        oid, _, ref = row.partition(b" ")
        if not OID.fullmatch(oid):
            raise ValueError("The Git bundle uses unsupported object IDs")
        if ref == b"HEAD":
            (scratch / "HEAD").write_bytes(oid + b"\n")
        elif ref.startswith(b"refs/") and not ref.startswith(b"refs/replace/"):
            _git(scratch, "update-ref", ref, oid)
        else:
            raise ValueError("The Git bundle contains unsupported references")


def import_base(project: Path, source: Path, revision: str) -> str:
    """Import a verified pack into a new primary repository and return the base ID."""
    try:
        _git(project, "init", "--quiet", "--template=", "--object-format=sha1", "-b", "main")
        with tempfile.TemporaryDirectory(dir=project.parent) as temp:
            scratch = Path(temp)
            _git(scratch, "init", "--quiet", "--bare", "--template=", "--object-format=sha1", "-b", "main")
            objects = None
            if source.is_dir():
                objects = _repository_view(source, scratch)
            elif source.is_file():
                _unbundle(source, scratch)
            else:
                raise ValueError("Use a regular local Git repository or a complete Git bundle")
            base = _git(scratch, "rev-parse", "--verify", "--end-of-options", revision + "^{commit}",
                        objects=objects).strip()
            if not OID.fullmatch(base):
                raise ValueError("The Git source uses unsupported object IDs")
            with tempfile.TemporaryFile(dir=scratch) as pack:
                _git(scratch, "pack-objects", "--stdout", "--revs", "--no-reuse-delta", "--no-use-bitmap-index",
                     objects=objects, input=base + b"\n", stdout=pack)
                pack.seek(0)
                _git(project, "index-pack", "--stdin", "--strict", stdin=pack)
    except (OSError, subprocess.SubprocessError) as error:
        raise ValueError("Could not import the selected revision from the local Git source") from error
    return base.decode("ascii")


def check_filters(project: Path) -> None:
    """Reject tracked files that declare a checkout filter such as Git LFS."""
    names = _git(project, "ls-files", "-z")
    attributes = _git(project, "check-attr", "--cached", "-z", "--stdin", "filter", input=names)
    if any(value not in (b"unset", b"unspecified") for value in attributes.split(b"\0")[2::3]):
        raise ValueError("The selected Git tree requires unsupported checkout filters")
