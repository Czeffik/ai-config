"""Shared participant paths and content fingerprints for offline verification."""

import hashlib
from pathlib import Path
import shutil


RUNNER = Path(__file__).resolve().parents[2]
REPO = RUNNER.parents[1]
SUITE = RUNNER.with_name("evals")
CASES_DIR = SUITE / "cases"
PROJECTS_DIR = CASES_DIR / "projects"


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
