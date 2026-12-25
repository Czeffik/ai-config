"""Own and clean disposable Codex agent workspaces."""

import fcntl
import json
import os
import re
import secrets
import signal
import stat
import subprocess
import sys
from contextlib import ExitStack, contextmanager, suppress


UID = os.getuid()
SYSTEM_TEMP = "/private/tmp" if sys.platform == "darwin" else "/tmp"
BASE = f"codex-agent-temp-{UID}"
OWNER = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
TOKEN = re.compile(r"[0-9a-f]{32}")
DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
HOOK_INPUT_LIMIT = 1024 * 1024


class ScratchError(Exception):
    pass


class RunInterrupted(Exception):
    pass


def valid_owner(value):
    return isinstance(value, str) and OWNER.fullmatch(value) is not None


def identity(info):
    birth = getattr(info, "st_birthtime_ns", None)
    if birth is None and hasattr(info, "st_birthtime"):
        birth = int(info.st_birthtime * 1_000_000_000)
    return (info.st_dev, info.st_ino, info.st_uid, birth)


def workspace_identity(directory, info, token, *, create=False):
    # Linux can recycle an inode and stat may lack a birth time. Bind the token
    # to the directory itself without leaving a file inside an empty checkout.
    if sys.platform == "linux":
        attribute = "user.codex_agent_temp"
        if create:
            os.setxattr(directory, attribute, token.encode("ascii"), os.XATTR_CREATE)
        if os.getxattr(directory, attribute) != token.encode("ascii"):
            raise ScratchError("workspace generation does not match")
    return identity(info)


@contextmanager
def open_directory(parent, name):
    fd = os.open(name, DIRECTORY, dir_fd=parent)
    try:
        yield fd
    finally:
        os.close(fd)


def linux_mount_id(fd):
    # A Linux bind mount can preserve the device and inode of its source.
    with suppress(FileNotFoundError):
        with open(f"/proc/self/fdinfo/{fd}", encoding="ascii") as info:
            for line in info:
                if line.startswith("mnt_id:"):
                    return line.split()[1]
    raise ScratchError("cannot identify the directory mount")


def require_same_mount(parent, fd, info):
    if info.st_dev != os.fstat(parent).st_dev:
        raise ScratchError("directory crosses a filesystem boundary")
    if sys.platform == "linux" and linux_mount_id(parent) != linux_mount_id(fd):
        raise ScratchError("directory crosses a mount boundary")


def require_current_entry(parent, name, info):
    current = os.stat(name, dir_fd=parent, follow_symlinks=False)
    if identity(current) != identity(info) or stat.S_IFMT(current.st_mode) != stat.S_IFMT(info.st_mode):
        raise ScratchError("directory entry changed")


def make_directory(parent, name):
    original_umask = os.umask(0o077)
    try:
        os.mkdir(name, 0o700, dir_fd=parent)
    finally:
        os.umask(original_umask)
    os.fsync(parent)


@contextmanager
def private_directory(parent, name, *, create=False):
    if create:
        with suppress(FileExistsError):
            make_directory(parent, name)
    with open_directory(parent, name) as fd:
        info = os.fstat(fd)
        if info.st_uid != UID or stat.S_IMODE(info.st_mode) != 0o700:
            raise ScratchError("workspace directory must be owned and private")
        require_same_mount(parent, fd, info)
        require_current_entry(parent, name, info)
        yield fd, info


@contextmanager
def namespace(owner, *, create=False, nonblocking=False):
    # Open the fixed path one component at a time, including on macOS where
    # /tmp is a symlink.
    with ExitStack() as stack:
        temp = stack.enter_context(open_directory(None, "/"))
        for component in SYSTEM_TEMP.strip("/").split("/"):
            temp = stack.enter_context(open_directory(temp, component))
        temp_info = os.fstat(temp)
        if temp_info.st_uid != 0 or not temp_info.st_mode & stat.S_ISVTX:
            raise ScratchError("system temporary directory must be root-owned and sticky")

        base, _ = stack.enter_context(private_directory(temp, BASE, create=create))
        workspaces, _ = stack.enter_context(private_directory(base, owner, create=create))
        lock = fcntl.LOCK_EX | (fcntl.LOCK_NB if nonblocking else 0)
        fcntl.flock(workspaces, lock)
        registry, _ = stack.enter_context(private_directory(workspaces, "registry", create=create))
        yield workspaces, registry


@contextmanager
def new_workspace(owner):
    # Hold a lock on this directory until the command exits. Other commands by
    # the same agent can still create and sweep unrelated workspaces.
    with ExitStack() as lease:
        with namespace(owner, create=True) as (workspaces, registry):
            token = secrets.token_hex(16)
            make_directory(workspaces, token)
            directory, info = lease.enter_context(private_directory(workspaces, token))
            fcntl.flock(directory, fcntl.LOCK_EX | fcntl.LOCK_NB)
            record = json.dumps(workspace_identity(directory, info, token, create=True)).encode("ascii")
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
            fd = os.open(f"{token}.active", flags, 0o600, dir_fd=registry)
            with os.fdopen(fd, "wb") as file:
                os.fchmod(file.fileno(), 0o600)
                file.write(record)
                file.flush()
                os.fsync(file.fileno())
            os.fsync(registry)
        yield token, os.path.join(SYSTEM_TEMP, BASE, owner, token)


def read_record(registry, name):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    fd = os.open(name, flags, dir_fd=registry)
    with os.fdopen(fd, "rb") as file:
        info = os.fstat(file.fileno())
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != UID or info.st_nlink != 1
                or stat.S_IMODE(info.st_mode) != 0o600):
            raise ScratchError("invalid workspace receipt")
        data = file.read(257)
        if len(data) > 256:
            raise ScratchError("invalid workspace receipt")
        record = json.loads(data)
    if (not isinstance(record, list) or len(record) != 4
            or any(type(value) is not int for value in record[:3])
            or record[2] != UID or (record[3] is not None and type(record[3]) is not int)):
        raise ScratchError("invalid workspace receipt")
    return tuple(record)


def release_workspace(workspaces, registry, token):
    ready = f"{token}.ready"
    active = f"{token}.active"
    try:
        expected = read_record(registry, ready)
    except FileNotFoundError:
        expected = read_record(registry, active)
    else:
        active = None

    with private_directory(workspaces, token) as (directory, info):
        fcntl.flock(directory, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if workspace_identity(directory, info, token) != expected:
            raise ScratchError("workspace identity does not match its receipt")
        if active is not None:
            # The namespace lock serializes release and sweep. Renaming is the
            # commit point, so interruption leaves either an active or ready receipt.
            os.rename(active, ready, src_dir_fd=registry, dst_dir_fd=registry)
        os.fsync(registry)


def remove_contents(fd, device):
    for name in os.listdir(fd):
        info = os.stat(name, dir_fd=fd, follow_symlinks=False)
        if info.st_uid != UID or info.st_dev != device:
            raise ScratchError("workspace contains an entry from another owner or filesystem")
        if stat.S_ISDIR(info.st_mode):
            with open_directory(fd, name) as child:
                child_info = os.fstat(child)
                if identity(child_info) != identity(info):
                    raise ScratchError("workspace directory changed")
                require_same_mount(fd, child, child_info)
                remove_contents(child, device)
                require_current_entry(fd, name, child_info)
                os.rmdir(name, dir_fd=fd)
        else:
            if info.st_nlink != 1:
                raise ScratchError("workspace contains a multiply linked entry")
            # Unlink leaf symlinks in place. Opening them could reach files
            # outside the workspace.
            require_current_entry(fd, name, info)
            os.unlink(name, dir_fd=fd)


def remove_released(workspaces, registry, token):
    ready = f"{token}.ready"
    expected = read_record(registry, ready)
    with ExitStack() as stack:
        try:
            fd, info = stack.enter_context(private_directory(workspaces, token))
        except FileNotFoundError:
            # An earlier sweep may have removed the directory before it could
            # remove the receipt.
            pass
        else:
            if workspace_identity(fd, info, token) != expected:
                raise ScratchError("workspace identity does not match its receipt")
            remove_contents(fd, info.st_dev)
            require_current_entry(workspaces, token, info)
            os.rmdir(token, dir_fd=workspaces)
    os.fsync(workspaces)
    os.unlink(ready, dir_fd=registry)
    os.fsync(registry)


def sweep_workspaces(owner, *, nonblocking=False):
    incomplete = False
    with ExitStack() as stack:
        try:
            workspaces, registry = stack.enter_context(namespace(owner, nonblocking=nonblocking))
        except FileNotFoundError:
            return
        # Snapshot receipt names because successful cleanup changes the registry.
        for name in os.listdir(registry):
            token = name.removesuffix(".ready")
            if token == name or TOKEN.fullmatch(token) is None:
                continue
            try:
                remove_released(workspaces, registry, token)
            except (OSError, ScratchError, ValueError, RecursionError):
                incomplete = True
    if incomplete:
        raise ScratchError("some released workspaces could not be swept")


def group_has_exited(pid):
    try:
        os.killpg(pid, 0)
    except ProcessLookupError:
        return True
    except OSError:
        pass
    return False


def foreground_status(command, env):
    child = None
    interrupted = None

    def interrupt(signum, _frame):
        nonlocal interrupted
        if interrupted is None:
            interrupted = signum
            if child is not None:
                raise RunInterrupted

    with ExitStack() as stack:
        for signum in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP, signal.SIGQUIT):
            previous = signal.signal(signum, interrupt)
            stack.callback(signal.signal, signum, previous)
        try:
            child = subprocess.Popen(command, env=env, start_new_session=True)
            if interrupted is not None:
                raise RunInterrupted
            status = child.wait()
            return (status, group_has_exited(child.pid)) if status >= 0 else (128 - status, False)
        except RunInterrupted:
            if child.returncode is None:
                with suppress(OSError):
                    os.killpg(child.pid, interrupted)
            return 128 + interrupted, False
        except OSError as error:
            if interrupted is not None:
                return 128 + interrupted, False
            print(f"agent-temp: {error}", file=sys.stderr)
            return (127 if isinstance(error, FileNotFoundError) else 126), False


def run_command(owner, command):
    with new_workspace(owner) as (token, path):
        env = dict(os.environ, TMPDIR=path, TEMP=path, TMP=path, AGENT_TMPDIR=path)
        status, finished = foreground_status(command, env)
    if finished:
        try:
            with namespace(owner) as (workspaces, registry):
                release_workspace(workspaces, registry, token)
                remove_released(workspaces, registry, token)
        except (OSError, ScratchError, ValueError, RecursionError) as error:
            print(f"agent-temp: cleanup incomplete at {path}: {error}", file=sys.stderr)
    else:
        print(f"agent-temp: retained {path} (completion uncertain)", file=sys.stderr)
    return status


def reject_constant(_value):
    raise ValueError("invalid JSON value")


def unique_fields(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("duplicate JSON field")
    return result


def hook_owner(payload):
    if not isinstance(payload, dict):
        return None
    event = payload.get("hook_event_name")
    session = payload.get("session_id")
    if not valid_owner(session):
        return None
    if event == "Stop" and payload.get("agent_id") is None:
        return session
    if event == "SubagentStop":
        agent = payload.get("agent_id")
        if valid_owner(agent) and agent != session:
            return agent
    return None


def hook():
    try:
        data = sys.stdin.buffer.read(HOOK_INPUT_LIMIT + 1)
        if len(data) <= HOOK_INPUT_LIMIT:
            payload = json.loads(data.decode("utf-8"), object_pairs_hook=unique_fields,
                                 parse_constant=reject_constant)
            owner = hook_owner(payload)
            if owner is not None:
                sweep_workspaces(owner, nonblocking=True)
    except (OSError, ScratchError, ValueError, RecursionError):
        pass
    print("{}")
    return 0


def main(args):
    if args == ["hook"]:
        return hook()
    owner = os.environ.get("CODEX_THREAD_ID")
    if not valid_owner(owner):
        print("agent-temp: CODEX_THREAD_ID must be a lowercase UUID", file=sys.stderr)
        return 2
    try:
        match args:
            case ["create"]:
                with new_workspace(owner) as (_, path):
                    print(path)
            case ["release", token] if TOKEN.fullmatch(token):
                with namespace(owner) as (workspaces, registry):
                    release_workspace(workspaces, registry, token)
            case ["sweep"]:
                sweep_workspaces(owner)
            case ["run", "--", command, *arguments] if command:
                return run_command(owner, [command, *arguments])
            case _:
                print("usage: scratch.py create | release TOKEN | sweep | run -- COMMAND [ARG...]",
                      file=sys.stderr)
                return 2
    except (OSError, ScratchError, ValueError) as error:
        print(f"agent-temp: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
