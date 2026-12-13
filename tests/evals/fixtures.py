"""Prepare isolated research fixtures and identify their exact inputs."""

import hashlib
import json
from pathlib import Path
import shutil
import subprocess

from fact_checks import response_instructions


SUITE = Path(__file__).resolve().parent
REPO = SUITE.parents[1]
CASES = json.loads((SUITE / "diagnostics/cases.json").read_text())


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


def routing_config(config, provider, recommendation):
    if provider not in config["providers"]:
        raise ValueError(f"No tier mapping for provider {provider!r} in the model configuration")
    config["defaults"]["selection"] = "recommended"
    recommendations = config["skills"]["research-topic"].get("recommendations", {})
    if recommendation == "present":
        assignment = recommendations.get(provider)
        if not assignment:
            raise ValueError(f"No research-topic recommendation for {provider!r}. "
                             "Supply the candidate recommendation with --models-config.")
        if (not isinstance(assignment, dict) or not isinstance(assignment.get("scope"), str)
                or not assignment["scope"].strip()):
            raise ValueError(f"Missing recommendation scope for {provider!r}")
        for role in ("researcher", "source_reviewer"):
            tier = assignment.get(role)
            if role == "researcher" and role not in assignment:
                tier = assignment.get("language_researcher")
            if tier in ("inherit", "session"):
                continue
            model = config["providers"][provider].get(tier)
            if isinstance(model, dict):
                model = model.get("model")
            if not isinstance(model, str) or not model.strip():
                raise ValueError(f"No model for recommended {role} tier {tier!r} on {provider!r}")
    else:
        recommendations.pop(provider, None)


def install_project_skills(args, work):
    for name in ("rules", "config", "skills"):
        shutil.copytree(REPO / name, work / name)
    settings = work / "config/models.json"
    if args.models_config:
        shutil.copyfile(args.models_config, settings)
    if CASES[args.case].get("paired"):
        config = json.loads(settings.read_text())
        routing_config(config, args.provider, args.recommendation)
        settings.write_text(json.dumps(config, indent=2) + "\n")

    catalog = work / (".claude" if args.client == "claude" else ".agents") / "skills"
    catalog.mkdir(parents=True)
    for skill in sorted((work / "skills").glob("*/SKILL.md")):
        if skill.read_text().strip():
            (catalog / skill.parent.name).symlink_to(skill.parent)


def prepare_project(args, work):
    work.mkdir()
    subprocess.run(["git", "init", "--quiet", str(work)], check=True)
    case = CASES[args.case]
    shutil.copytree(SUITE / "diagnostics" / case.get("sourceDirectory", "sources"), work / "sources")
    prompt = case["prompt"]
    if args.child_effort:
        effort = "provider-default" if args.child_effort == "default" else args.child_effort
        prompt = prompt.replace("{child_effort}", effort)
    if instructions := response_instructions(args.case):
        prompt += "\n\n" + instructions
    if case["checks"].get("researchers"):
        prompt += (" Send the proposed final JSON with citations to the reviewer. Ask them to reply exactly "
                   "APPROVED if correct, otherwise list corrections. Resubmit material changes for review.")
    if case.get("inlineSources"):
        for source in sorted((work / "sources").glob("*.txt")):
            prompt += f"\n\n{source.name}\n{source.read_text().rstrip()}"
        if not case.get("paired"):
            return prompt

    install_project_skills(args, work)
    if args.client == "claude":
        prompt = prompt.replace("$research-topic", "/research-topic")
    if case.get("paired") and args.provider != "openai":
        # The endpoint name can differ from the client and the model.
        prompt += f" The active provider key in the model configuration is {args.provider}."
    return prompt


def save_participant_inputs(args, run):
    work = run / "project"
    prompt = prepare_project(args, work)
    prompt_file = run / "prompt.txt"
    prompt_file.write_text(prompt)
    files = sorted((work / "sources").glob("*.txt"))
    for name in ("skills/research-topic/SKILL.md", "config/agent-tiers.md", "config/models.json"):
        if (work / name).is_file():
            files.append(work / name)
    hashes = {str(path.relative_to(work)): file_digest(path) for path in files}
    hashes["prompt.txt"] = file_digest(prompt_file)
    return prompt, {"fixture_sha256": fixture_sha256(run), "sha256": hashes}
