"""Disposable, offline decision CLI fixture backed by a real Git checkout."""

from contextlib import suppress
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys

from infrastructure.artifacts import REPO, RUNNER


RULE_CASE = "rules/architecture.json"
SMALL_CATALOG = (RULE_CASE, "implement-change/dispatch-labels.json")


class Fixture:
    def __init__(self, base):
        self.base = base
        self.repo = base / "checkout"
        self.bin = base / "bin"
        self.home = base / "personal"
        self.latest = self.repo / "tests/evals/skills.md"
        self.published = self.latest.with_name("latest.json")
        self.repo.mkdir()
        (self.bin / "calls").mkdir(parents=True)
        (self.home / ".codex").mkdir(parents=True)
        (self.home / ".agents/skills/personal").mkdir(parents=True)
        for name in (".codex/AGENTS.md", ".codex/hooks.json", ".codex/config.toml", ".agents/skills/personal/SKILL.md"):
            (self.home / name).write_text("PRIVATE_MARKER")
        (self.home / ".codex/auth.json").write_text("{}")
        self.env = {"PATH": str(self.bin), "TMPDIR": str(base), "HOME": str(self.home),
                    "CODEX_HOME": str(self.home / ".codex"), "CODEX_THREAD_ID": "parent",
                    "PRIVATE_MARKER": "personal", "PYTHONDONTWRITEBYTECODE": "1"}
        # Only the test participant and Git are discoverable, even on a logged-in workstation.
        (self.bin / "git").symlink_to(shutil.which("git"))
        executable = self.bin / "codex"
        executable.write_text(f"#!{sys.executable}\n" + (RUNNER / "tests/participant_stub.py").read_text())
        executable.chmod(0o700)
        for name in ("config", "skills", "rules", "tests/evals", "tests/evals_runner"):
            shutil.copytree(REPO / name, self.repo / name,
                            ignore=shutil.ignore_patterns("__pycache__", "results", "latest.json", "skills.md"))
        for name in ("AGENTS.md", ".gitignore", "bin/ai-runner", "documentation/delivery.md",
                     "documentation/ai-runner.md"):
            path = self.repo / name
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(REPO / name, path)
        self.git("init", "-q")
        # Background Git maintenance can recreate .git/info after fixture cleanup starts.
        self.git("config", "maintenance.auto", "false")
        self.commit()

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, env=self.env, text=True, timeout=10).strip()

    def commit(self):
        self.git("add", ".")
        self.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                 "commit", "-qm", "Prepare evaluation inputs")

    def use_decision_cases(self, *names):
        """Keep the named cases and their suites in this disposable checkout."""
        cases = self.repo / "tests/evals/cases/decisions"
        keep = {cases / name for name in names}
        missing = keep - set(cases.glob("*/*.json"))
        if missing:
            raise AssertionError(f"Missing decision fixtures: {sorted(missing)}")
        for path in cases.glob("*/*.json"):
            if path not in keep:
                path.unlink()
        suites = {path.parent.name for path in keep}
        for path in (self.repo / "skills").glob("*/SKILL.md"):
            if path.parent.name not in suites:
                path.unlink()
        self.commit()

    def run_python(self, *args):
        command = [sys.executable, "-B", *args]
        # A private process group lets cleanup stop both the CLI and its participants.
        process = subprocess.Popen(command, cwd=self.repo, env=self.env, text=True, stdout=subprocess.PIPE,
                                   stderr=subprocess.PIPE, start_new_session=True)
        try:
            stdout, stderr = process.communicate(timeout=30)
        except BaseException as error:
            with suppress(ProcessLookupError):
                os.killpg(process.pid, signal.SIGKILL)
            try:
                process.wait(timeout=2)
            except subprocess.TimeoutExpired as cleanup_error:
                error.add_note(str(cleanup_error))
            if isinstance(error, subprocess.TimeoutExpired):
                output = (error.stdout or b"") + (error.stderr or b"")
                raise AssertionError(f"CLI timed out: {args}\n{output.decode(errors='replace')}") from error
            raise
        finally:
            process.stdout.close()
            process.stderr.close()
        return subprocess.CompletedProcess(command, process.returncode, stdout, stderr)

    def invoke(self, *args):
        return self.run_python("tests/evals_runner/evaluate.py", *args)

    def calls(self):
        return [json.loads(p.read_text()) for p in (self.bin / "calls").iterdir()]


class MatrixFixture(Fixture):
    def invoke(self, *args):
        return super().invoke("matrix", *args)

    def prices(self, rates):
        path = self.bin / "prices.json"
        path.write_text(json.dumps({"openai": {"basis": "Fixture USD, 2026-10-01", "rates": rates}}))
        return str(path)

    @staticmethod
    def batch(run):
        return Path(next(line.split(": ", 1)[1] for line in run.stdout.splitlines() if line.startswith("Raw runs: ")))
