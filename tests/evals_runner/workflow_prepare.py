"""Prepare the fixed Shuttle task and isolated delivery runtime without launching agents."""

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

from artifacts import CASES_DIR, MEASURED_PATHS, PROJECTS_DIR, REPO, SHUTTLE_FILES, copy_fixture, file_digest
from model_settings import selection
from runtime_inputs import copy_shared_inputs, copy_skill_inputs


CASE_DIR = CASES_DIR / "workflows/shuttle"
PROJECT_DIR = PROJECTS_DIR / "shuttle"
CASE = json.loads((CASE_DIR / "case.json").read_text(encoding="utf-8"))
PROVIDER = "openai"
CLIENT = "codex"
BASE_FILES = tuple(name for name in SHUTTLE_FILES if name != "TASK.md")
RUN_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")


def digest(value):
    encoded = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(encoded.encode("ascii")).hexdigest()


def git(repo, *args, raw=False):
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1", GIT_NO_REPLACE_OBJECTS="1",
               GIT_AUTHOR_DATE="2000-01-01T00:00:00+00:00", GIT_COMMITTER_DATE="2000-01-01T00:00:00+00:00")
    result = subprocess.run(
        ["git", "-C", str(repo), "-c", f"core.hooksPath={os.devnull}", "-c", "core.autocrlf=false",
         "-c", "core.fsmonitor=false",
         "-c", "user.name=Shuttle Evaluation", "-c", "user.email=eval@example.invalid", *args],
        env=env, text=not raw, capture_output=True, timeout=30,
    )
    if result.returncode:
        raise ValueError(f"Git {args[0]} failed for the workflow evidence")
    return result.stdout if raw else result.stdout.strip()


def _commit(directory, message):
    git(directory, "init", "--quiet", "--template=", "--object-format=sha1", "-b", "main")
    git(directory, "add", "--all")
    git(directory, "commit", "--quiet", "--no-gpg-sign", "-m", message)
    return git(directory, "rev-parse", "HEAD")


def source_revision(expected=None):
    revision = git(REPO, "rev-parse", "HEAD")
    paths = (*MEASURED_PATHS, "ai-runner", "documentation/delivery.md", "documentation/ai-runner.md")
    if git(REPO, "status", "--porcelain", "--untracked-files=all", "--", *paths):
        raise ValueError("Workflow evaluation requires committed measurement inputs")
    if expected is None:
        return revision
    recovery = "Use the original committed evaluation source revision"
    if not isinstance(expected, str) or not re.fullmatch(r"[a-f0-9]{40}|[a-f0-9]{64}", expected):
        raise ValueError(recovery)
    try:
        original = git(REPO, "rev-parse", "--verify", expected + "^{commit}")
    except ValueError as error:
        raise ValueError(recovery) from error
    if original != expected:
        raise ValueError(recovery)
    if git(REPO, "diff", "--name-only", "--no-ext-diff", original, revision, "--", *paths):
        raise ValueError(f"Measured workflow inputs changed. {recovery}")
    return expected


def _load_config():
    return json.loads((REPO / "config/models.json").read_text(encoding="utf-8"))


def _team(variant, config):
    overrides = {role: dict(tier=tier, effort=effort) for role, (tier, effort) in CASE["teams"][variant].items()}
    config["skills"]["deliver-task"]["roles"] = overrides
    result = selection.resolve_team(selection.TeamSelection(config, PROVIDER, skill="deliver-task", client=CLIENT))
    if isinstance(result, selection.SelectionRejected):
        raise ValueError(result.message)
    if not result.selected or any(not item.model or not item.effort for item in result.selected):
        raise ValueError("A Shuttle team must specify a model and effort for every role")
    return [[item.role, item.model, item.effort] for item in result.selected]


def preview_workflow(variant=None):
    """Show declared team order and assignments with no writes or participant calls."""
    if variant is not None and variant not in CASE["teams"]:
        raise ValueError("Unknown Shuttle team variant")
    teams = [{"variant": name, "order": order, "team": _team(name, _load_config())}
             for order, name in enumerate(CASE["teams"]) if variant is None or name == variant]
    return {"task": CASE["task"], "rubric": CASE["rubric"], "provider": PROVIDER, "client": CLIENT, "teams": teams}


def case_inputs():
    return {
        "brief_hash": file_digest(CASE_DIR / "brief.md"),
        "grader_hash": file_digest(PROJECT_DIR / "acceptance.py"),
        "starter_hash": digest([(name, file_digest(PROJECT_DIR / "project" / name)) for name in BASE_FILES]),
        "case_hash": digest({key: value for key, value in CASE.items() if key != "teams"}),
    }


def _runtime(destination, config):
    copy_shared_inputs(REPO, destination)
    for manifest in sorted((REPO / "skills").glob("*/SKILL.md")):
        copy_skill_inputs(REPO, destination, manifest.parent.name)
    copy_fixture(REPO, destination, ("ai-runner", "config/model_selection.py", "config/preview.py",
                                     "documentation/delivery.md", "documentation/ai-runner.md"), overlay=True)
    (destination / "config/models.json").write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")
    return _commit(destination, "Prepare isolated delivery runtime")


def validate_runtime(runtime, manifest):
    source_revision(manifest["revision"])
    config = _load_config()
    team = _team(manifest["variant"], config)
    with tempfile.TemporaryDirectory() as temporary:
        expected = Path(temporary) / "runtime"
        revision = _runtime(expected, config)
    if team != manifest["team"] or revision != manifest["runtime_revision"]:
        raise ValueError("Prepared team or runtime differs from committed evaluation inputs")
    if (git(runtime, "rev-parse", "HEAD") != revision
            or file_digest(runtime / "config/models.json") != manifest["configuration"]
            or git(runtime, "status", "--porcelain", "--untracked-files=all")):
        raise ValueError("Prepared workflow runtime changed")


def prepare_workflow(destination, variant, run_id):
    """Create one private run directory. Supply its brief and runtime to an isolated session."""
    if not RUN_ID.fullmatch(run_id):
        raise ValueError("Invalid ai-runner ID")
    revision = source_revision()
    preview = preview_workflow(variant)
    config = _load_config()
    team = _team(variant, config)
    destination = Path(destination).resolve()
    if destination.is_relative_to(REPO) and not destination.is_relative_to(REPO / "tests/evals/results"):
        raise ValueError("Prepare the workflow outside the repository or under private evaluation outputs")
    destination.mkdir(mode=0o700, parents=True)
    try:
        project = copy_fixture(PROJECT_DIR / "project", destination / "project", BASE_FILES)
        base = _commit(project, "Start Shuttle booking exercise")
        runtime = destination / "runtime"
        runtime_revision = _runtime(runtime, config)
        catalog = destination / "codex-home/skills"
        catalog.mkdir(parents=True)
        for manifest in sorted((runtime / "skills").glob("*/SKILL.md")):
            name = manifest.parent.name
            (catalog / name).symlink_to(Path("../../runtime/skills") / name, target_is_directory=True)
        copy_fixture(CASE_DIR, destination, ("brief.md",), overlay=True)
        manifest = {
            "version": 1, "run": run_id, "task": CASE["task"], "condition": CASE["condition"],
            "rubric": CASE["rubric"], "provider": PROVIDER, "client_kind": CLIENT, "base": base,
            "configuration": file_digest(runtime / "config/models.json"), "runtime_revision": runtime_revision,
            "revision": revision, "variant": variant, "order": preview["teams"][0]["order"], "team": team,
            **case_inputs(),
        }
        source_revision(revision)
        (destination / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        return manifest
    except Exception:
        shutil.rmtree(destination)
        raise
