"""Run an experiment-local grader with only its selected frozen input."""

from hashlib import sha256
import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile

from domain.experiment_grades import finding
from domain.parsing import parse_answer
from infrastructure.delivery_project import git
from infrastructure.delivery_checks import IMAGE_ID, _local_docker, container, resolve_image


def _read_regular(path, *, dir_fd=None):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(path, flags, dir_fd=dir_fd), "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError("Expected an ordinary file without links")
        return stream.read()


def _plugin_bytes(directory, spec):
    path = Path(spec["python"])
    if path.is_absolute() or ".." in path.parts or path.suffix != ".py":
        raise ValueError("Select a relative Python file inside the experiment")
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    try:
        descriptor = os.open(directory.resolve(strict=True), flags)
        try:
            for part in path.parts[:-1]:
                child = os.open(part, flags, dir_fd=descriptor)
                os.close(descriptor)
                descriptor = child
            return _read_regular(path.name, dir_fd=descriptor)
        finally:
            os.close(descriptor)
    except (OSError, ValueError) as error:
        raise ValueError("Select an existing ordinary Python file without redirected paths") from error


def plugin_digest(directory: Path, spec) -> str:
    return sha256(_plugin_bytes(directory, spec)).hexdigest()


def exclude_plugin(project, directory, spec):
    """The isolated checkout contains precisely the objects reachable from the selected base."""
    blob = git(project, "hash-object", "--stdin", input=_plugin_bytes(directory, spec))
    if git(project, "cat-file", "--batch-check=%(objecttype)", input=blob).strip() == b"blob":
        raise ValueError("The participant history contains a private grader")


def _pinned_image(spec):
    image = spec.get("image")
    if not isinstance(image, str) or not IMAGE_ID.fullmatch(image):
        raise ValueError("Select a pinned local Python image ID")
    return image


def _qualify_image(image, docker):
    if resolve_image(image, docker) != image:
        raise ValueError("Local Python image ID changed")


def qualify(spec) -> str:
    """Prove the selected offline image can run Python without loading the grader."""
    image = _pinned_image(spec)
    with tempfile.TemporaryDirectory() as config, tempfile.TemporaryDirectory() as work:
        docker = _local_docker(config)
        _qualify_image(image, docker)
        desk = Path(work).resolve()
        desk.chmod(0o755)
        probe = "import os, sys; assert sys.version_info.major == 3 and os.getuid() != 0; print('Python 3')"
        status, output = container(docker, desk, image, "python", ["-I", "-B", "-c", probe])
        if status or output.strip() != "Python 3":
            raise ValueError("Local grading image must run Python 3 as a non-root user")
    return image


def _selected_input(packet, evidence, work):
    if packet.is_symlink():
        raise ValueError("Evidence packet was redirected")
    if evidence == "source":
        source = packet.resolve(strict=True) / "source"
        if not stat.S_ISDIR(source.lstat().st_mode):
            raise ValueError("Expected an ordinary frozen source directory")
        return source, "/desk"
    source_name, name = {"commits": ("commits.txt", "commits.txt"), "response": ("handoff.txt", "response.txt")}[evidence]
    data = _read_regular(packet / source_name)
    desk = work / "desk"
    desk.mkdir(mode=0o755)
    file = desk / name
    file.write_bytes(data)
    file.chmod(0o644)
    return desk, f"/desk/{name}"


def _outcome(spec, status, reason):
    return finding(spec, {"status": status, "score": None, "reason": reason, "evidence": ""})


def run_plugin(directory: Path, spec, expected_sha256, packet: Path, prompt: str):
    """Grade an already verified candidate packet with the exact inspected plugin bytes."""
    try:
        program = _plugin_bytes(directory, spec)
        if sha256(program).hexdigest() != expected_sha256:
            raise ValueError("Python grader changed since preview")
        with tempfile.TemporaryDirectory() as config, tempfile.TemporaryDirectory() as work:
            work = Path(work).resolve()
            try:
                desk, path = _selected_input(packet, spec["evidence"], work)
            except FileNotFoundError:
                return _outcome(spec, "unverified", "Selected evidence was not captured")
            if any(char in str(desk) for char in ',"'):
                raise ValueError("Invalid grading mount path")
            tools = work / "grader"
            tools.mkdir(mode=0o755)
            plugin = tools / "check.py"
            plugin.write_bytes(program)
            plugin.chmod(0o644)
            request = work / "request.json"
            request.write_text(json.dumps({"evidence": spec["evidence"], "path": path, "prompt": prompt,
                                           "range": spec.get("range")}), encoding="utf-8")
            image = _pinned_image(spec)
            docker = _local_docker(config)
            _qualify_image(image, docker)
            code, output = container(docker, desk, image, "python", ["-I", "-B", "/checks/check.py"],
                                     probe=request, tools=tools, strict_utf8=True)
        if plugin_digest(directory, spec) != expected_sha256:
            raise ValueError("Python grader changed during grading")
    except subprocess.TimeoutExpired:
        return _outcome(spec, "error", "Python grader timed out")
    except UnicodeDecodeError:
        return _outcome(spec, "error", "Python grader returned invalid UTF-8")
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        return _outcome(spec, "error", str(error))
    if code:
        return _outcome(spec, "error", f"Python grader exited with status {code}")
    try:
        return finding(spec, parse_answer(output))
    except ValueError:
        return _outcome(spec, "error", "Python grader returned an invalid structured result")
