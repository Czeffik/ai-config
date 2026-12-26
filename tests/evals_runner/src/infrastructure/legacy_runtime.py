"""Read the frozen runtime inputs for Python evaluation compatibility."""

import json
from pathlib import Path
import re
from types import ModuleType

from infrastructure.artifacts import RUNNER, copy_fixture, file_digest


FIXTURE = RUNNER / "legacy_runtime"
MANIFEST = "inventory.json"


def verify_inventory(fixture=FIXTURE):
    manifest_path = fixture / MANIFEST
    if fixture.is_symlink() or manifest_path.is_symlink() or not manifest_path.is_file():
        raise ValueError("Legacy evaluation inventory requires regular fixture paths")
    try:
        inventory = json.loads(manifest_path.read_text(encoding="utf-8"))
        if type(inventory["version"]) is not int or inventory["version"] != 1:
            raise ValueError("unsupported inventory version")
        expected = set()
        for entry in inventory["files"]:
            path = Path(entry["path"])
            if (path.is_absolute() or ".." in path.parts or path in expected or path == Path(MANIFEST)
                    or not re.fullmatch(r"[a-f0-9]{40}", entry["revision"])
                    or not re.fullmatch(r"[a-f0-9]{64}", entry["sha256"])
                    or entry["mode"] not in {"0644", "0755"} or type(entry["prepared"]) is not bool):
                raise ValueError(f"invalid inventory entry for {path}")
            expected.add(path)
        actual = set()
        for source in fixture.rglob("*"):
            if source.is_symlink() or not (source.is_dir() or source.is_file()):
                raise ValueError(f"unexpected file type at {source.relative_to(fixture)}")
            if source.is_file() and source != manifest_path:
                actual.add(source.relative_to(fixture))
        if not expected or actual != expected:
            raise ValueError(f"inventory paths differ: {sorted(map(str, actual ^ expected))}")
        for entry in inventory["files"]:
            source = fixture / entry["path"]
            # Git distinguishes executable files from regular files independently of umask.
            mode = "0755" if source.stat().st_mode & 0o100 else "0644"
            if mode != entry["mode"] or file_digest(source) != entry["sha256"]:
                raise ValueError(f"fingerprint mismatch for {entry['path']}")
    except (OSError, ValueError, TypeError, KeyError) as error:
        raise ValueError(f"Legacy evaluation fixture: {error}") from error
    return inventory


def verified_file(name):
    inventory = verify_inventory()
    if name not in {entry["path"] for entry in inventory["files"]}:
        raise ValueError(f"Legacy evaluation input is outside the inventory: {name}")
    return FIXTURE / name


def load_module(name, path):
    """Load checked source without reading or creating fixture bytecode."""
    source = verified_file(path)
    module = ModuleType(name)
    module.__file__ = str(source)
    exec(compile(source.read_bytes(), str(source), "exec"), vars(module))
    return module


def copy_runtime(destination):
    inventory = verify_inventory()
    paths = [entry["path"] for entry in inventory["files"] if entry["prepared"]]
    return copy_fixture(FIXTURE, destination, paths, overlay=True)
