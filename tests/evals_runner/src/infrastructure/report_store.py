"""Publish validated measurement snapshots and regenerate their Markdown views."""

from contextlib import contextmanager
import fcntl
import os
from pathlib import Path
import subprocess
from tempfile import NamedTemporaryFile

from infrastructure.artifacts import SUITE
from domain.measurements import Rejected, Snapshot, update
from domain.report_data import decode, encode, parse_advice, scope_data, scope_digest, scopes, validate_advice


LATEST = "latest.json"


@contextmanager
def _locked(directory):
    work = directory / "results"
    work.mkdir(parents=True, exist_ok=True)
    # Keep one stable inode for the lock, including after a process exits abruptly.
    with (work / ".publication.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield work


def _read(directory, *, missing_ok=False):
    try:
        return decode((directory / LATEST).read_text(encoding="utf-8"))
    except FileNotFoundError:
        if missing_ok:
            return None
        raise ValueError("No published results") from None


def validate_current(directory=SUITE):
    """Reject unreadable public results without creating files before model dispatch."""
    try:
        _read(Path(directory), missing_ok=True)
    except ValueError as error:
        raise ValueError(f"Invalid published {LATEST}: {error}") from error


def _committed_editions(directory):
    def git(*args):
        return subprocess.run(
            ["git", "-C", str(directory), *args], stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, check=False,
        )

    prefix = git("rev-parse", "--show-prefix")
    if prefix.returncode:
        return
    path = os.fsdecode(prefix.stdout.removesuffix(b"\n")) + LATEST
    commits = git("log", "--first-parent", "--format=%H", "--", LATEST)
    if commits.returncode:
        return
    for commit in commits.stdout.decode("ascii").splitlines():
        content = git("show", f"{commit}:{path}")
        if content.returncode == 0:
            try:
                edition = decode(content.stdout.decode("utf-8"))
            except ValueError:
                continue
            yield edition


def _replace(path, content, work):
    data = content.encode("utf-8")
    try:
        if path.read_bytes() == data:
            return
    except FileNotFoundError:
        pass

    with NamedTemporaryFile(dir=work, prefix=".publication-", delete=False) as handle:
        temporary = Path(handle.name)
        try:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
            handle.close()
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)


def _write_pages(directory, work, snapshot, advice, groups, pages):
    for name, content in pages(snapshot, advice, groups).items():
        _replace(directory / name, content, work)


def publish(observations, directory=SUITE, *, pages):
    """Refresh evidenced results under a lock, then regenerate the Markdown."""
    directory = Path(directory)
    with _locked(directory) as work:
        history = _committed_editions(directory)
        if (directory / LATEST).exists():
            previous, advice, groups = _read(directory)
        else:
            previous, advice, groups = next(history, (Snapshot(), {}, {}))
        snapshot = update(previous, observations, (edition for edition, _, _ in history))
        if isinstance(snapshot, Rejected):
            raise ValueError(snapshot.message)
        advice = validate_advice(snapshot, advice, drop_stale=True)
        _replace(directory / LATEST, encode(snapshot, advice, groups), work)
        _write_pages(directory, work, snapshot, advice, groups, pages)
        return snapshot


def render(directory=SUITE, *, pages):
    """Regenerate Markdown from the canonical report, without consulting Git."""
    directory = Path(directory)
    with _locked(directory) as work:
        snapshot, advice, groups = _read(directory)
        _write_pages(directory, work, snapshot, advice, groups, pages)
        return snapshot


def show(scope=None, directory=SUITE):
    """Return sanitized metrics and the advice digest for each requested task."""
    snapshot, _, _ = _read(Path(directory))
    selected = (scope,) if scope is not None else sorted(scopes(snapshot))
    return {key: {"digest": scope_digest(snapshot, key), **scope_data(snapshot, key)}
            for key in selected}


def save_advice(path, directory=SUITE, *, pages):
    """Merge a JSON advice file whose digests match the current scoped metrics."""
    incoming = parse_advice(Path(path).read_text(encoding="utf-8"))
    directory = Path(directory)
    with _locked(directory) as work:
        snapshot, advice, groups = _read(directory)
        advice.update(validate_advice(snapshot, incoming))
        _replace(directory / LATEST, encode(snapshot, advice, groups), work)
        _write_pages(directory, work, snapshot, advice, groups, pages)
        return snapshot
