"""Shared participant paths and content fingerprints for offline verification."""

import hashlib
import json
from pathlib import Path
import shutil


RUNNER = Path(__file__).resolve().parent.parent
REPO = RUNNER.parents[1]
SUITE = RUNNER.with_name("evals")
CASES_DIR = SUITE / "cases"
PROJECTS_DIR = CASES_DIR / "projects"

# Select inputs by directory so reports and private runs beside the cases stay out.
MEASURED_PATHS = ("config", "skills", "rules", "tests/evals_runner", "tests/evals/cases",
                  "tests/evals/standards")
SHUTTLE_FILES = (".gitignore", "README.md", "TASK.md", "bookings.py", "shuttle.py", "store.py",
                 "tests/test_shuttle.py")


def fixture_file(base, name):
    """Resolve an allowlisted regular file without following fixture links."""
    path = base / name
    anchor = REPO if base.is_relative_to(REPO) else base
    for entry in (path, *path.parents):
        if entry.is_symlink():
            raise ValueError(f"Unexpected link in fixture: {entry}")
        if entry == anchor:
            break
    if not path.is_file():
        raise ValueError(f"Missing regular fixture file: {path}")
    return path


def copy_fixture(base, destination, names, *, overlay=False):
    """Copy only the files supplied by the fixture's inventory."""
    destination.mkdir(parents=True, exist_ok=overlay)
    for name in names:
        source = fixture_file(base, name)
        output = destination / name
        output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, output)
    return destination


def file_digest(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def fixture_sha256(run_dir):
    """Hash the prompt, project files and skill discovery links independently of the run location."""
    work = (run_dir / "project").resolve()
    if not (work / "sources").is_dir():
        raise ValueError("Missing source collection for the fixture digest")
    prompt_hash = file_digest(run_dir / "prompt.txt")
    entries = [["prompt.txt", "file", prompt_hash]]
    for entry in sorted(work.iterdir()):
        if entry.name == ".git":
            continue
        paths = sorted(entry.rglob("*")) if entry.is_dir() and not entry.is_symlink() else [entry]
        for path in paths:
            name = "project/" + path.relative_to(work).as_posix()
            if path.is_symlink():
                target = path.resolve(strict=True).relative_to(work).as_posix()
                entries.append([name, "link", target])
            elif path.is_file():
                entries.append([name, "file", file_digest(path)])
    manifest = json.dumps(entries, ensure_ascii=True, separators=(",", ":")).encode("ascii")
    return hashlib.sha256(manifest).hexdigest()
