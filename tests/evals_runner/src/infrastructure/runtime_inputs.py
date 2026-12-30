"""Copy the installer's runtime inventory into isolated participant projects."""

import re
import shutil


def _valid_name(name):
    return re.fullmatch(r"[a-z0-9][a-z0-9-]*", name) is not None


def _active_file(path):
    return path.is_file() and bool(path.read_text().strip())


def _copy_input(repo, project, source):
    destination = project / source.relative_to(repo)
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, destination)


def copy_shared_inputs(repo, project):
    rules = (source for source in sorted((repo / "rules").glob("*.md")) if _valid_name(source.stem))
    for source in (*rules, repo / "config/agent-tiers.md", repo / "config/models.json"):
        if _active_file(source):
            _copy_input(repo, project, source)


def copy_skill_inputs(repo, project, name):
    """Copy an active skill and report whether it is available for discovery."""
    # Participant environments have no operator authority or trusted launcher.
    if name == "ai-runner":
        return False
    skill = repo / "skills" / name
    manifest = skill / "SKILL.md"
    if not _valid_name(name) or skill.is_symlink() or manifest.is_symlink() or not _active_file(manifest):
        return False

    files = [manifest]
    if not (skill / "agents").is_symlink():
        files.append(skill / "agents/openai.yaml")
    references = skill / "references"
    if not references.is_symlink():
        files.extend(path for path in sorted(references.glob("*.md"))
                     if not path.name.startswith(".") and path.name != "AGENTS.md")
    if name == "deliver-task":
        files.extend((skill / "run.sh", skill / "state.py"))
    for source in files:
        if source.is_file() and not source.is_symlink():
            _copy_input(repo, project, source)
    return True
