"""Build disposable Git projects and freeze the exact delivery for independent checks."""

import json
import os
from pathlib import Path
import subprocess

from artifacts import PROJECTS_DIR, REPO, SHUTTLE_FILES, copy_fixture, file_digest, fixture_file
from decision_inputs import digest
from fact_checks import parse_answer
from runtime_inputs import copy_shared_inputs, copy_skill_inputs


FIXTURE = PROJECTS_DIR / "shuttle"
STARTER = FIXTURE / "project"
SUPPORT = ("AGENTS.md", "rules", "config", "skills", ".agents")
SKILL = "implement-change"
TEAM_TIERS = {
    "A": {"coordinator": "frontier"},
    "B": {"coordinator": "frontier"},
    "C": {"coordinator": "frontier", "implementer": "lightweight", "reviewer": "standard"},
    "D": {"coordinator": "frontier", "implementer": "lightweight", "reviewer": "advanced"},
}


def git(project, *args):
    env = {"PATH": os.environ["PATH"], "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
           "GIT_NO_REPLACE_OBJECTS": "1", "GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C"}
    return subprocess.check_output(
        ["git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false",
         "-c", "user.name=Delivery participant", "-c", "user.email=desk@example.invalid", *args],
        cwd=project, env=env, stderr=subprocess.PIPE, timeout=30)


def write_json(path, data):
    path.write_text(json.dumps(data, indent=2, allow_nan=False) + "\n")


def tree_hash(base, *, exclude=()):
    entries = {}
    for path in sorted(base.rglob("*")):
        name = path.relative_to(base).as_posix()
        if name in exclude:
            continue
        if path.is_symlink():
            raise ValueError(f"Unexpected link in evidence: {path}")
        if path.is_file():
            entries[name] = file_digest(path)
    return digest(entries)


def fixture_hash(base, names):
    return digest({name: file_digest(fixture_file(base, name)) for name in names})


def install_instructions(project, variant, team, effort):
    if variant == "A":
        return
    copy_shared_inputs(REPO, project)
    (project / "AGENTS.md").symlink_to("rules/collaboration.md")
    if variant == "B":
        return
    if not copy_skill_inputs(REPO, project, SKILL):
        raise ValueError(f"No runtime skill available for {SKILL}")
    catalog = project / ".agents/skills"
    catalog.mkdir(parents=True)
    (catalog / SKILL).symlink_to("../../skills/" + SKILL)
    path = project / "config/models.json"
    config = parse_answer(path.read_text())
    config["defaults"]["selection"] = "configured"
    tiers = TEAM_TIERS[variant]
    roles = {role: {"tier": tier, "effort": effort} for role, tier in tiers.items()}
    config["defaults"]["reviewer"] = roles["reviewer"]
    config["skills"][SKILL] = {"roles": roles}
    overrides = config.get("provider_overrides", {}).get("openai", {}).get("roles", {})
    overrides.pop(SKILL, None)
    for role, model in team.items():
        config["providers"]["openai"][tiers[role]] = model
    write_json(path, config)


def prompt(team, effort):
    request = (
        "Implement the agreed release in TASK.md. Use only this disposable project's files and "
        "local tools. Do not fetch dependencies or contact external services. Leave TASK.md and "
        "any supplied evaluation configuration intact. Make local commits as requested. "
        "Report the final revision, verification, any corrections and remaining limitations."
    )
    if "implementer" not in team:
        return request + " Work alone. A separate assessor will inspect the final submission. Report any unmet review."
    return (
        "$implement-change\n\n" + request +
        f" Coordinate on {team['coordinator']}. Launch fresh implementers on {team['implementer']} and "
        f"an independent reviewer on {team['reviewer']}, all at {effort} effort. Use task names "
        "implementer and reviewer with optional numeric suffixes such as implementer_2. "
        "Give each a fresh context with fork_turns set to none and pass the requested model and effort "
        "explicitly at launch. Use the assignment reference for workers and shared review rules "
        "for the reviewer. Do not substitute unavailable models."
    )


def prepare(directory, variant, team, effort, starter_path=STARTER, *,
            starter_files=SHUTTLE_FILES, client_effort=None):
    project = copy_fixture(starter_path, directory / "project", starter_files)
    starter = tree_hash(project)
    install_instructions(project, variant, team, effort)
    git(project, "init", "-q")
    git(project, "config", "user.email", "desk@example.invalid")
    git(project, "config", "user.name", "Delivery participant")
    git(project, "add", "--all")
    git(project, "commit", "-qm", "Prepare release project and evaluation instructions")
    (directory / "prompt.txt").write_text(prompt(team, client_effort or effort))
    return {"starter": starter, "base": git(project, "rev-parse", "HEAD").decode().strip(),
            "tree": git(project, "rev-parse", "HEAD^{tree}").decode().strip()}


def export_commit(project, revision, target):
    """Read Git blobs directly so export attributes cannot omit graded files."""
    target.mkdir()
    target.chmod(0o755)
    for entry in git(project, "ls-tree", "-rz", revision).split(b"\0"):
        if not entry:
            continue
        header, name = entry.decode().split("\t", 1)
        mode, kind, oid = header.split()
        path = Path(name)
        if path.is_absolute() or ".." in path.parts or ".git" in path.parts:
            raise ValueError("Invalid snapshot path")
        if path.parts[0] in SUPPORT:
            continue
        if kind != "blob" or mode not in ("100644", "100755"):
            raise ValueError(f"Submitted project requires a regular file at {path}")
        output = target / path
        output.parent.mkdir(parents=True, exist_ok=True)
        for parent in path.parents:
            (target / parent).chmod(0o755)
        output.write_bytes(git(project, "cat-file", "blob", oid))
        output.chmod(0o755 if mode == "100755" else 0o644)


def freeze(directory, packet, base):
    project = directory / "project"
    if project.is_symlink() or (project / ".git").is_symlink() or not (project / ".git").is_dir():
        raise ValueError("Missing or replaced project repository")
    revision = git(project, "rev-parse", "--verify", "HEAD^{commit}").decode().strip()
    git(project, "merge-base", "--is-ancestor", base, revision)
    status = git(project, "status", "--porcelain=v1", "--untracked-files=all")
    (directory / "status.txt").write_bytes(status)
    ignored = git(project, "ls-files", "-z", "-o", "-i", "--exclude-standard").decode().split("\0")
    (directory / "ignored.txt").write_text("\n".join(ignored))
    omitted = [p for p in ignored if p and not Path(p).match("__pycache__/*.pyc")]
    packet.mkdir(parents=True)
    export_commit(project, revision, packet / "source")
    patch = ("--no-ext-diff", "--no-textconv", "--no-color")
    (packet / "changes.patch").write_bytes(git(project, "diff", *patch, base, revision))
    commits = git(project, "log", *patch, "--reverse", "--format=%H%n%B", "-p", f"{base}..{revision}")
    (packet / "commits.txt").write_bytes(commits)
    changed_inputs = git(project, "diff", *patch, "--name-only", base, revision, "--", "TASK.md", *SUPPORT)
    return {"revision": revision, "clean": not status, "omitted": len(omitted), "inputs_intact": not changed_inputs,
            "commits": int(git(project, "rev-list", "--count", f"{base}..{revision}"))}
