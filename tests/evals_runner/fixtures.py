"""Prepare isolated research fixtures and identify their exact inputs."""

import json
from pathlib import Path
import shutil
import subprocess

from artifacts import REPO, copy_fixture, file_digest, fixture_sha256
from fact_checks import DIAGNOSTICS, response_instructions
from runtime_inputs import copy_shared_inputs, copy_skill_inputs


CASES = json.loads((DIAGNOSTICS / "cases.json").read_text())
SOURCE_FILES = {"sources": ("fi.txt", "sv.txt"), "topic-sources": ("exports.txt", "visits.txt")}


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
    copy_shared_inputs(REPO, work)
    settings = work / "config/models.json"
    if args.models_config:
        shutil.copyfile(args.models_config, settings)
    if CASES[args.case].get("paired"):
        config = json.loads(settings.read_text())
        routing_config(config, args.provider, args.recommendation)
        settings.write_text(json.dumps(config, indent=2) + "\n")

    catalog = work / (".claude" if args.client == "claude" else ".agents") / "skills"
    catalog.mkdir(parents=True)
    for manifest in sorted((REPO / "skills").glob("*/SKILL.md")):
        name = manifest.parent.name
        if copy_skill_inputs(REPO, work, name):
            (catalog / name).symlink_to(Path("../../skills") / name)


def prepare_project(args, work):
    work.mkdir()
    subprocess.run(["git", "init", "--quiet", str(work)], check=True)
    case = CASES[args.case]
    source_directory = case.get("sourceDirectory", "sources")
    copy_fixture(DIAGNOSTICS / source_directory, work / "sources", SOURCE_FILES[source_directory])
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
    if args.case in ("narrow", "topics", "solo", "research", "coverage"):
        prompt += "\n\nKeep the coordinator model and effort selected at launch."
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
