"""Save private drafts and install the verified files owned by one experiment."""

from contextlib import contextmanager
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import stat
import tempfile

from domain.parsing import parse_answer
from infrastructure.artifacts import SUITE
from infrastructure.experiment_store import private_root


PAGE = "readme.md"
HISTORY = "history.json"
WALLET = (PAGE, HISTORY, "scores.svg", "usd.svg", "tokens.svg")
MANIFEST = "manifest.json"
JOURNAL = ".report-install"
PLACEHOLDER = re.compile(r"\{\{[^{}\n]+\}\}")


def _direct(path):
    path = path.absolute()
    if path != path.resolve():
        raise ValueError(f"Redirected report path: {path.name}")
    return path


def _slot(parent, name):
    if any(entry.name.casefold() == name.casefold() and entry.name != name for entry in parent.iterdir()):
        raise ValueError(f"Report destination has a case collision: {name}")
    return _direct(parent / name)


def _read(path, *, optional=False):
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    except FileNotFoundError:
        if optional:
            return None
        raise ValueError(f"Missing report file: {path.name}") from None
    except OSError as error:
        raise ValueError(f"Cannot read report file: {path.name}") from error
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError(f"Expected a regular unlinked report file: {path.name}")
        with os.fdopen(fd, "rb", closefd=False) as stream:
            return stream.read()
    finally:
        os.close(fd)


def _hash(content):
    return None if content is None else sha256(content).hexdigest()


def _json(data):
    return (json.dumps(data, sort_keys=True, allow_nan=False) + "\n").encode("utf-8")


def _definition(path, definition, *, publication=False):
    path = _direct(path)
    original = _read(path)
    if parse_answer(original.decode("utf-8")) != definition:
        raise ValueError("Report definition differs from its source file")
    owner, name = path.parent, definition["name"]
    experiments = SUITE / "experiments"
    canonical = experiments / "wallet"
    layout = definition["reporting"]["layout"]
    if name.casefold() == "wallet" or owner.name.casefold() == "wallet":
        if (owner, name, layout, path.name) != (canonical, "wallet", "wallet", "experiment.json"):
            raise ValueError("The canonical Wallet report requires its owning definition")
    if publication:
        if path.name != "experiment.json" or owner.name != name:
            raise ValueError("Installation requires the owning name/experiment.json")
        _slot(owner.parent, owner.name)
        _slot(owner, path.name)
        if any(os.path.lexists(parent / ".git") for parent in (owner, *owner.parents)):
            if owner.parent != experiments or any(os.path.lexists(parent / ".git") for parent in (owner, experiments, SUITE)):
                raise ValueError("Install a tracked report under this checkout's tests/evals/experiments")
            if layout == "wallet" and owner != canonical:
                raise ValueError("Install Wallet copies in private experiment directories")
    return path, _hash(original), layout


def _contents(files, definition, layout):
    names = WALLET if layout == "wallet" else (PAGE,)
    if layout not in ("wallet", "summary") or set(files) != set(names):
        raise ValueError("Expected the exact generated report file set")
    if any(not isinstance(content, str) or not content.strip() for content in files.values()):
        raise ValueError("Every report file requires generated content")
    heading = files[PAGE].splitlines()[0]
    name = definition["name"]
    if (layout == "wallet" and not heading.startswith("# Wallet evaluation · ")
            or layout == "summary" and heading != f"# Experiment · {name}"):
        raise ValueError("The generated report must identify its owner")
    return {name: files[name].encode("utf-8") for name in names}


def _history(owner, layout, expected):
    if layout == "wallet":
        current = _hash(_read(_direct(owner / "report" / HISTORY)))
        if expected != current:
            raise ValueError("Wallet history changed. Generate a fresh draft from the current history")
    elif expected is not None:
        raise ValueError("Only Wallet reports have a history dependency")


def _manifest(path, definition_sha, history_sha, files):
    return {"version": 1, "definition": str(path), "definition_sha256": definition_sha, "history_sha256": history_sha,
            "generated": {name: _hash(content) for name, content in files.items()}}


def save_draft(directory: Path, definition_path: Path, definition: dict, files: dict[str, str], *, history_sha256=None):
    path, definition_sha, layout = _definition(definition_path, definition)
    contents = _contents(files, definition, layout)
    _history(path.parent, layout, history_sha256)
    draft = private_root(_direct(directory), create=True)
    try:
        for name, content in contents.items():
            (draft / name).write_bytes(content)
        (draft / MANIFEST).write_bytes(_json(_manifest(path, definition_sha, history_sha256, contents)))
    except BaseException:
        shutil.rmtree(draft)
        raise
    return draft


def _review_matches(generated, reviewed, layout):
    page = reviewed[PAGE].decode("utf-8")
    if "{{" in page or "}}" in page or any(reviewed[name] != data for name, data in generated.items() if name != PAGE):
        raise ValueError("Complete every review placeholder and retain the generated report files")
    model = generated[PAGE].decode("utf-8")
    parts = PLACEHOLDER.split(model)
    if len(parts) == 1:
        if page != model:
            raise ValueError("Reviewed page changed generated content")
        return
    if layout != "wallet" or not page.startswith(parts[0]):
        raise ValueError("Reviewed page changed generated content")
    remainder = page[len(parts[0]):]
    for boundary in parts[1:-1]:
        if not boundary or boundary not in remainder:
            raise ValueError("Reviewed page changed generated content")
        prose, _, remainder = remainder.partition(boundary)
        if not prose.strip():
            raise ValueError("Each review placeholder requires prose")
    tail = parts[-1]
    if not remainder.endswith(tail) or not (remainder[:-len(tail)] if tail else remainder).strip():
        raise ValueError("Each review placeholder requires prose and the unchanged generated content")


def _targets(owner, definition, layout):
    targets = {PAGE: _slot(owner, PAGE)}
    if layout == "wallet":
        report = _slot(owner, "report")
        if not report.is_dir():
            raise ValueError("Missing owned Wallet report directory")
        targets.update({name: _slot(report, name) for name in WALLET[1:]})
    for task in definition["tasks"]:
        for item in task["inputs"]:
            source = item["source"]
            if item["type"] == "git" and source != "wallet-starter":
                location = (owner / source).resolve()
                if any(path.is_relative_to(location) or _aliases_source(path, location) for path in targets.values()):
                    raise ValueError("A report destination overlaps a task source")
    return targets


def _aliases_source(target, source):
    return source.exists() and any(parent.exists() and parent.samefile(source) for parent in (target, *target.parents))


def _current(targets):
    return {name: _read(_direct(path), optional=True) for name, path in targets.items()}


def _check_destination(before, generated, layout):
    page = before[PAGE]
    if page is not None:
        heading = page.partition(b"\n")[0]
        if layout == "wallet":
            owned = heading.startswith("# Wallet evaluation · ".encode())
        else:
            owned = heading == generated[PAGE].partition(b"\n")[0]
        if not owned:
            raise ValueError("Refuse to replace an unrelated readme.md")
    if layout == "wallet":
        present = {name for name, content in before.items() if content is not None}
        if present not in ({HISTORY}, set(WALLET)):
            raise ValueError("Wallet destination contains a partial report")
        for name in present - {PAGE, HISTORY}:
            title = re.search(rb"<title>[^<]+</title>", generated[name])
            if title is None or not before[name].startswith(b"<svg ") or title.group() not in before[name]:
                raise ValueError(f"Refuse to replace an unrelated chart: {name}")


@contextmanager
def _writer(owner):
    fd = os.open(owner, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise ValueError("Another writer is installing a report for this experiment") from error
        yield
    finally:
        os.close(fd)


def _sync(directory):
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _replace(path, content, *, staging=None):
    with tempfile.NamedTemporaryFile(dir=staging or path.parent, prefix=".report-file-", delete=False) as handle:
        temporary = Path(handle.name)
        try:
            handle.write(content)
            os.fchmod(handle.fileno(), 0o644)
            handle.flush()
            os.fsync(handle.fileno())
            handle.close()
            os.replace(temporary, path)
            _sync(path.parent)
        finally:
            temporary.unlink(missing_ok=True)


def _finish(journal):
    with tempfile.TemporaryDirectory(dir=journal.parent, prefix=".report-cleanup-") as temporary:
        os.rename(journal, Path(temporary) / "completed")
        _sync(journal.parent)


def _recover(journal, targets, definition_sha):
    manifest = parse_answer(_read(_direct(journal / MANIFEST)).decode("utf-8"))
    keys = set(targets)
    if (manifest.get("definition_sha256") != definition_sha or set(manifest.get("before", {})) != keys
            or set(manifest.get("after", {})) != keys):
        raise ValueError("Interrupted report installation needs recovery from its original definition")
    previous = {name: None if digest is None else _read(_direct(journal / name))
                for name, digest in manifest["before"].items()}
    current = _current(targets)
    for name in targets:
        if (_hash(previous[name]) != manifest["before"][name]
                or _hash(current[name]) not in (manifest["before"][name], manifest["after"][name])):
            raise ValueError("Interrupted report installation encountered changed files. The prior edition is in .report-install")
    for name, path in targets.items():
        if current[name] != previous[name]:
            if previous[name] is None:
                path.unlink()
                _sync(path.parent)
            else:
                _replace(path, previous[name], staging=journal)
    _finish(journal)


def _copy(journal, targets, before, reviewed, definition_sha, recheck):
    if before == reviewed:
        recheck()
        return
    with tempfile.TemporaryDirectory(dir=journal.parent, prefix=".report-stage-") as directory:
        staging = Path(directory)
        for name, content in before.items():
            if content is not None:
                _replace(staging / name, content)
        _replace(staging / MANIFEST, _json({"definition_sha256": definition_sha,
                                           "before": {name: _hash(data) for name, data in before.items()},
                                           "after": {name: _hash(data) for name, data in reviewed.items()}}))
        recheck()
        if os.path.lexists(journal):
            raise ValueError("Report recovery directory appeared during installation")
        os.rename(staging, journal)
        _sync(journal.parent)
    try:
        for name, path in targets.items():
            if reviewed[name] != before[name]:
                _replace(path, reviewed[name], staging=journal)
        if _current(targets) != reviewed:
            raise ValueError("Installed report differs from the verified draft")
    except BaseException:
        _recover(journal, targets, definition_sha)
        raise
    _finish(journal)


def install_reviewed(directory: Path, definition_path: Path, definition: dict, files: dict[str, str], *, history_sha256=None):
    source, definition_sha, layout = _definition(definition_path, definition, publication=True)
    owner = source.parent
    contents = _contents(files, definition, layout)
    draft = private_root(_direct(directory))
    with _writer(owner):
        targets = _targets(owner, definition, layout)
        journal = _slot(owner, JOURNAL)
        if journal.exists():
            _recover(journal, targets, definition_sha)
        if set(path.name for path in draft.iterdir()) != {*contents, MANIFEST}:
            raise ValueError("Expected the complete private reviewed draft file set")
        if parse_answer(_read(draft / MANIFEST).decode("utf-8")) != _manifest(source, definition_sha, history_sha256, contents):
            raise ValueError("Draft differs from its definition, history, or freshly verified generated files")
        reviewed = {name: _read(draft / name) for name in contents}
        _review_matches(contents, reviewed, layout)
        before = _current(targets)
        _check_destination(before, contents, layout)

        def recheck():
            _history(owner, layout, history_sha256)
            if _hash(_read(source)) != definition_sha or _current(targets) != before:
                raise ValueError("Report inputs or existing publication changed during installation")

        _copy(journal, targets, before, reviewed, definition_sha, recheck)
    return targets[PAGE]
