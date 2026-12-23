"""Prepare isolated research fixtures and identify their exact inputs."""

from copy import deepcopy
import json
from pathlib import Path
import subprocess

from infrastructure.artifacts import REPO, copy_fixture, file_digest, fixture_sha256
from infrastructure.fact_inputs import DIAGNOSTICS, response_instructions
from infrastructure.research_roles import child_assignments, coordinator_assignment
from infrastructure.runtime_inputs import copy_shared_inputs, copy_skill_inputs


CASES = json.loads((DIAGNOSTICS / "cases.json").read_text())
DEFAULT_CONFIG = REPO / "config/models.json"
SOURCE_FILES = {"sources": ("fi.txt", "sv.txt"), "topic-sources": ("exports.txt", "visits.txt")}


def routing_config(config, provider, recommendation):
    config = deepcopy(config)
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
        if not ({"researcher", "language_researcher"} & assignment.keys()) or "source_reviewer" not in assignment:
            raise ValueError(f"Specify a researcher and source reviewer in the recommendation for {provider!r}")
    else:
        recommendations.pop(provider, None)
    return config


def trial_settings(args, case, model, effort, recommendation):
    child_effort = None
    if "{child_effort}" in CASES[case]["prompt"]:
        child_effort = args.child_effort or effort or "medium"
    return {"case": case, "provider": args.provider, "client_kind": args.client,
            "requested_model": model, "requested_effort": effort, "requested_child_effort": child_effort,
            "recommendation": recommendation}


def prepare_settings(meta, config):
    coordinator = coordinator_assignment(meta, config)
    if meta["recommendation"]:
        config = routing_config(config, meta["provider"], meta["recommendation"])
    child_assignments(meta, config, coordinator.model)
    return config, coordinator.effort


def install_project_skills(args, work, config_text):
    copy_shared_inputs(REPO, work)
    (work / "config/models.json").write_text(config_text)

    catalog = work / (".claude" if args.client == "claude" else ".agents") / "skills"
    catalog.mkdir(parents=True)
    for manifest in sorted((REPO / "skills").glob("*/SKILL.md")):
        name = manifest.parent.name
        if copy_skill_inputs(REPO, work, name):
            (catalog / name).symlink_to(Path("../../skills") / name)


def prepare_project(args, work, config_text, child_effort):
    work.mkdir()
    subprocess.run(["git", "init", "--quiet", str(work)], check=True)
    case = CASES[args.case]
    source_directory = case.get("sourceDirectory", "sources")
    copy_fixture(DIAGNOSTICS / source_directory, work / "sources", SOURCE_FILES[source_directory])
    prompt = case["prompt"]
    if child_effort:
        effort = "provider-default" if child_effort == "default" else child_effort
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

    install_project_skills(args, work, config_text)
    if args.case in ("narrow", "topics", "solo", "research", "coverage"):
        prompt += "\n\nKeep the coordinator model and effort selected at launch."
    if args.client == "claude":
        prompt = prompt.replace("$research-topic", "/research-topic")
    if case.get("paired") and args.provider != "openai":
        # The endpoint name can differ from the client and the model.
        prompt += f" The active provider key in the model configuration is {args.provider}."
    return prompt


def save_participant_inputs(args, run, config_text, child_effort):
    work = run / "project"
    prompt = prepare_project(args, work, config_text, child_effort)
    prompt_file = run / "prompt.txt"
    prompt_file.write_text(prompt)
    files = sorted((work / "sources").glob("*.txt"))
    for name in ("skills/research-topic/SKILL.md", "config/agent-tiers.md", "config/models.json"):
        if (work / name).is_file():
            files.append(work / name)
    hashes = {str(path.relative_to(work)): file_digest(path) for path in files}
    hashes["prompt.txt"] = file_digest(prompt_file)
    return prompt, {"fixture_sha256": fixture_sha256(run), "sha256": hashes}
