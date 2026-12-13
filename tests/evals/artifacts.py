"""Shared participant paths and content fingerprints for offline verification."""

import hashlib
import json
from pathlib import Path


SUITE = Path(__file__).resolve().parent
REPO = SUITE.parents[1]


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
