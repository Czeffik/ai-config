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
from infrastructure.delivery_project import tree_hash, write_json
from infrastructure.experiment_task_runtime import task_runtime, task_source
from infrastructure.runtime_inputs import copy_shared_inputs, copy_skill_inputs
from infrastructure.wallet_comparison import ADAPTERS, shared_case


ROLES = ("planner", "planReviewer", "implementer", "corrector", "codeReviewer")
TASK_RULES = ("clean-code", "testing", "commits")


def prepare_guidance(directory, adapter, requested, runtime):
    directory.mkdir()
    if adapter == "plain":
        return
    if adapter == "task":
        for name in TASK_RULES:
            filename = name + ".md"
            (directory / filename).write_bytes(task_source(runtime, "rules/" + filename))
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


def task_launcher(runtime):
    path = "config/models.json"
    models = task_source(runtime, path)
    return {"revision": runtime["revision"], "path": path, "digest": "sha256:" + hashlib.sha256(models).hexdigest()}


def variant_inputs(directory, variant, shared, *, runtime=None):
    adapter = variant["adapter"]
    task = adapter == "task"
    prepare_guidance(directory, adapter, variant["requested"], runtime)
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
        material["launcher"] = task_launcher(runtime)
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
        sources["task_runtime"] = task_runtime()
    return sources


def preview(config):
    expanded = expand(config)
    task = any(v["adapter"] == "task" for v in expanded["variants"].values())
    runtime = runtime_inputs(task)
    task_pin = runtime.get("task_runtime")
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp).resolve()
        shared = case_inputs(prepare(root, linked=False), config)
        variants = {name: variant_inputs(root / f"arm-{i}", v, shared, runtime=task_pin)
                    for i, (name, v) in enumerate(expanded["variants"].items())}
    client = Path.home() / ".local/bin/codex"
    plan = {**expanded, "config": config, "shared": shared, "variants": variants,
            "codex_sha256": file_digest(client) if client.is_file() else None,
            "shared_sha256": digest(shared), "grader_sha256": digest(shared["grader"]),
            "price_sha256": digest(shared["price"]), "runtime_sha256": digest(runtime), "task_runtime": task_pin}
    return {**plan, "plan_sha256": digest(plan)}
