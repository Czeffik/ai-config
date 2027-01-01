"""Construct and run isolated Codex CLI processes."""

from contextlib import contextmanager
import json
import os
from pathlib import Path
import signal
import subprocess
from tempfile import TemporaryDirectory


TIMEOUT = 1800


def codex_command(run, provider, model, effort):
    command = ["codex", "exec", "--sandbox", "read-only", "--json",
               "--model", model, "--cd", str(run / "project"), "-o", str(run / "answer.txt"),
               "-c", f"model_provider={json.dumps(provider)}"]
    if effort:
        command.extend(["-c", f"model_reasoning_effort={json.dumps(effort)}"])
    return command + ["-"]


@contextmanager
def isolated_home(auth):
    """Expose the CLI login only for the process lifetime, outside the measured workspace."""
    with TemporaryDirectory(prefix="eval-home-") as name:
        base = Path(name).resolve()
        home, tmp = base / "home", base / "tmp"
        codex = home / ".codex"
        codex.mkdir(parents=True)
        tmp.mkdir()
        env = {k: os.environ[k] for k in ("PATH", "LANG", "LC_ALL", "HTTPS_PROXY", "HTTP_PROXY",
                                         "NO_PROXY", "SSL_CERT_FILE") if k in os.environ}
        env.update(HOME=str(home), CODEX_HOME=str(codex), TMPDIR=str(tmp))
        if auth:
            (codex / "auth.json").symlink_to(auth)
        yield env


def login():
    home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
    auth = home.resolve() / "auth.json"
    if not auth.is_file():
        raise ValueError("Isolated Codex runs require a file-backed CLI login in CODEX_HOME")
    return auth


def run_client(command, project, env, request, out, err, *, timeout=TIMEOUT, verify_stop=False):
    with subprocess.Popen(command, cwd=project, env=env, stdin=subprocess.PIPE, start_new_session=True,
                          text=True, stdout=out, stderr=err) as process:
        try:
            process.communicate(request, timeout=timeout)
        except BaseException:
            # Stop the owned session before the checkout or temporary login can be reused.
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait(timeout=10)
            raise
        finally:
            if verify_stop:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                else:
                    raise subprocess.SubprocessError("Client left a process group running")
        return process.returncode
