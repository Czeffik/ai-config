"""Resolve the trusted case, actual guidance, fixed check commands and role assignments."""

import hashlib
import json
from pathlib import Path
import shutil
import sys
import tempfile

from domain.experiment import expand
from domain.parsing import parse_answer
from domain.trials import digest
from infrastructure.artifacts import REPO, RUNNER, file_digest, fixture_file
from infrastructure.comparison_project import prepare
from infrastructure.delivery_project import git, tree_hash, write_json
from infrastructure.runtime_inputs import copy_shared_inputs, copy_skill_inputs
from infrastructure.wallet_comparison import ADAPTERS, shared_case


ROLES = ("planner", "planReviewer", "implementer", "corrector", "codeReviewer")
TASK_RULES = ("clean-code", "testing", "commits")


def prepare_guidance(directory, adapter, requested):
    directory.mkdir()
    if adapter == "plain":
        return
    if adapter == "task":
        for name in TASK_RULES:
            path = fixture_file(REPO / "rules", name + ".md")
            shutil.copyfile(path, directory / path.name)
        return
    copy_shared_inputs(REPO, directory)
    models = directory / "config/models.json"
    config = parse_answer(models.read_text())
    assignment = {"tier": "experiment", "effort": requested["effort"]}
    config["providers"]["openai"] = {"experiment": requested["model"]}
    config["provider_overrides"].pop("openai", None)
    config["defaults"] = dict(selection="configured", **dict.fromkeys(("coordinator", "reviewer", "worker"), assignment))
    for name, skill in config["skills"].items():
        config["skills"][name] = {"roles": dict.fromkeys(skill["roles"], assignment)}
    write_json(models, config)
    if adapter == "skills":
        for name in ("deliver-task", "define-task", "implement-change"):
            if not copy_skill_inputs(REPO, directory, name):
                raise ValueError(f"Missing skill {name}")
        (directory / "documentation").mkdir()
        for name in ("delivery.md", "runner-recovery.md", "ai-runner.md"):
            shutil.copyfile(fixture_file(REPO / "documentation", name), directory / "documentation" / name)


def task_recipe(shared, variant):
    budget = shared["budgets"]
    model = {k: variant["requested"][k] for k in ("model", "effort")}
    check = str(RUNNER / "src/infrastructure/wallet_check.py")
    environment = shared["environment"]
    commands = [[sys.executable, "-I", "-B", check, environment["image"], suite] for suite in environment["checks"]]
    return {"setup": [], "checks": commands, "models": dict.fromkeys(ROLES, model),
            "maxCalls": budget["task_calls"], "timeoutSeconds": budget["call_seconds"],
            "parallel": variant["parallelism"], "planRevisions": 1, "corrections": 2,
            **({"maxTokens": budget["task_token_threshold"]} if budget["task_token_threshold"] is not None else {})}


def participant_request(shared):
    packet = {key: shared[key] for key in ("scope", "participant_checks", "submission", "rubric")}
    return (shared["request"] + "\nUse only the supplied project. No external services. "
            "Commands and release requirements follow. Only public and submitted checks are available to you.\n"
            + json.dumps(packet, sort_keys=True))


def task_launcher():
    revision = git(REPO, "rev-parse", "--verify", "HEAD^{commit}").decode().strip()
    path = "config/models.json"
    models = git(REPO, "cat-file", "blob", f"{revision}:{path}")
    return {"revision": revision, "path": path, "digest": "sha256:" + hashlib.sha256(models).hexdigest()}


def variant_inputs(directory, variant, shared, *, launcher=None):
    adapter = variant["adapter"]
    prepare_guidance(directory, adapter, variant["requested"])
    task = adapter == "task"
    capability = ADAPTERS["task-serial" if task else adapter]
    prompt = participant_request(shared)
    if task:
        prompt += "\nSelected guidance for all task roles\n" + "\n".join(
            (directory / (name + ".md")).read_text() for name in TASK_RULES)
        if len(prompt) > 16000:
            raise ValueError("Selected task guidance exceeds the task CLI request limit")
    else:
        prompt += "\n" + capability["instructions"]
    material = {**variant, "prompt": prompt, "guidance_sha256": tree_hash(directory),
                "rules": capability["rules"], "skills": capability["skills"],
                "worktree": "linked" if task else "primary",
                "recipe": task_recipe(shared, variant) if task else None}
    if task:
        # Share one pin across the preview. Recompute it for each actual attempt.
        material["launcher"] = launcher or task_launcher()
    return {**material, "variant_sha256": digest(material)}


def case_inputs(binding, config):
    case = shared_case(binding, config["environment"]["image"])
    # The legacy rehearsal's requested model and illustrative budgets are not controls here.
    del case["requested"]
    case["environment"].update(config["environment"])
    case["budgets"] = {**config["budgets"], **{k: v for k, v in case["budgets"].items() if k.startswith("suite_")}}
    return {**case, "approval": config["approval"], "retry": config["retry"], "price": config["price"]}


def runtime_inputs(task):
    sources = {str(path.relative_to(REPO)): file_digest(path) for path in (RUNNER / "src").rglob("*.py")}
    for path in ("wallet_codex_stub.py", "wallet_role_stub.py"):
        sources[path] = file_digest(RUNNER / "tests/fixtures" / path)
    if task:
        dist = REPO / "ai-runner/dist"
        sources["runner"] = tree_hash(dist) if dist.is_dir() else None
        for path in ("bin/ai-runner", "ai-runner/package-lock.json", "config/models.json"):
            sources[path] = file_digest(REPO / path)
    return sources


def preview(config):
    expanded = expand(config)
    task = any(v["adapter"] == "task" for v in expanded["variants"].values())
    launcher = task_launcher() if task else None
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp).resolve()
        shared = case_inputs(prepare(root, linked=False), config)
        variants = {name: variant_inputs(root / f"arm-{i}", v, shared, launcher=launcher)
                    for i, (name, v) in enumerate(expanded["variants"].items())}
    client = Path.home() / ".local/bin/codex"
    plan = {**expanded, "config": config, "shared": shared, "variants": variants,
            "codex_sha256": file_digest(client) if client.is_file() else None,
            "shared_sha256": digest(shared), "grader_sha256": digest(shared["grader"]),
            "price_sha256": digest(shared["price"]), "runtime_sha256": digest(runtime_inputs(task))}
    return {**plan, "plan_sha256": digest(plan)}
