"""Fixed entry point for participant-visible Wallet suites."""

from contextlib import ExitStack, contextmanager
import os
import shutil
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import time

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from infrastructure import delivery_checks, java_delivery
from infrastructure.artifacts import fixture_file
from infrastructure.comparison_project import SCOPE, _safe_path


SUITES = {"public": "PublicChecks", "submitted": "SubmissionTests"}
REPLAY_OBSERVER_FILES = {
    "WalletReplay.java": "WalletReplay.java",
    "replay-observer/ObserveReplay.java": "ObserveReplay.java",
    "replay-observer/observe.sh": "observe.sh",
    "replay-observer/bin/java": "bin/java",
}
MAX_ENTRIES = 4096
MAX_SOURCE = 64 * 1024 * 1024
MAX_JAVA_FILE = 2 * 1024 * 1024


@contextmanager
def _directory(name, parent=None):
    fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
    try:
        yield fd
    finally:
        os.close(fd)


def _time_left(deadline):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError("Wallet check deadline expired")
    return remaining


def _copy_file(directory, name):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(name, flags, dir_fd=directory), "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > MAX_JAVA_FILE:
            raise ValueError("Expected a bounded regular Java source file")
        data = stream.read(MAX_JAVA_FILE + 1)
        if len(data) > MAX_JAVA_FILE:
            raise ValueError("Java source file exceeded the check limit")
        return data


def _copy_tree(directory, relative, source, deadline, budget):
    with os.scandir(directory) as entries:
        for entry in entries:
            _time_left(deadline)
            budget["entries"] += 1
            if budget["entries"] > MAX_ENTRIES:
                raise ValueError("Java source inventory exceeded the check limit")
            path = relative / entry.name
            if entry.name.startswith(".") or not _safe_path(path.as_posix()):
                continue
            if entry.is_dir(follow_symlinks=False):
                with _directory(entry.name, directory) as child:
                    _copy_tree(child, path, source, deadline, budget)
            elif path.suffix == ".java":
                data = _copy_file(directory, entry.name)
                budget["bytes"] += len(data)
                if budget["bytes"] > MAX_SOURCE:
                    raise ValueError("Java source exceeded the check limit")
                target = source / path
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
                target.chmod(0o644)


def _copy_java(project, source, deadline):
    budget = {"entries": 0, "bytes": 0}
    with _directory(project) as workspace:
        for name in SCOPE["java_roots"]:
            with ExitStack() as stack:
                directory = workspace
                try:
                    for part in Path(name).parts:
                        directory = stack.enter_context(_directory(part, directory))
                except FileNotFoundError:
                    continue
                _copy_tree(directory, Path(name), source, deadline, budget)


def _stage_replay_observer(tools):
    observer = tools / "replay-observer"
    for source, target in REPLAY_OBSERVER_FILES.items():
        path = observer / target
        path.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
        shutil.copyfile(fixture_file(java_delivery.STANDARDS, source), path)
        path.chmod(0o755 if target == "bin/java" else 0o644)


def check(project, image, suite, endpoint, *, deadline=None):
    if (suite not in SUITES or not delivery_checks.IMAGE_ID.fullmatch(image)
            or not endpoint.startswith("unix:///")):
        raise ValueError("Expected a participant check and local Docker")
    deadline = time.monotonic() + delivery_checks.TIMEOUT if deadline is None else deadline
    with tempfile.TemporaryDirectory() as work:
        root = Path(work).resolve()
        source = root / "source"
        source.mkdir(mode=0o755)
        _copy_java(project, source, deadline)
        tools = java_delivery.checker_files(root, suite)
        docker = ["docker", "--config", work, "--host", endpoint]
        entry, *args = java_delivery.check_command(suite)
        if suite == "submitted":
            _stage_replay_observer(tools)
            args = ["/checks/replay-observer/observe.sh", "/tmp/product", "javac", entry, *args]
        # Each check runs in its own CLI process, with a bound on the container run and its existing cleanup.
        previous_timeout = delivery_checks.TIMEOUT
        delivery_checks.TIMEOUT = min(previous_timeout, _time_left(deadline))
        try:
            code, output = delivery_checks.container(docker, source, image, entry, args, tools=tools)
        finally:
            delivery_checks.TIMEOUT = previous_timeout
        print(f"{suite} ({SUITES[suite]})\n{output}")
        return code


def main(args):
    if args[0] == "--bridge":
        _, project, image, suite, endpoint, deadline = args
        try:
            return check(Path(project), image, suite, endpoint, deadline=float(deadline))
        except (TimeoutError, subprocess.TimeoutExpired):
            print("Wallet check exceeded its deadline.")
            return 124
        except (OSError, ValueError, RecursionError, subprocess.SubprocessError):
            print("Wallet check could not read eligible Java files or complete the isolated check.")
            return 1
    raise ValueError("Expected the standalone Wallet bridge invocation")


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
