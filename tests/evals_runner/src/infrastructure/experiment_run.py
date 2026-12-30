"""Dispatch the inspected matrix once and journal every original and explicit retry."""

from pathlib import Path
import os
import shutil
import subprocess
import time

from domain.trials import digest
from infrastructure import delivery_checks, java_delivery
from infrastructure.comparison_project import prepare
from infrastructure.delivery_project import git, tree_hash
from infrastructure.experiment_codex import run_codex
from infrastructure.experiment_launcher import launch_task
from infrastructure.experiment_plan import case_inputs, preview, runtime_inputs, variant_inputs
from infrastructure.experiment_store import begin, checkpoint, freeze, grade, private_root, start, writer
from infrastructure.participant import login


def preflight(plan, live, expected, isolated_host, interactive):
    if expected is not None and expected != plan["plan_sha256"]:
        raise ValueError("Experiment drifted from the inspected plan")
    adapters = {v["adapter"] for v in plan["variants"].values()}
    if live:
        if not expected or not isolated_host or "fixtures" in plan["config"]:
            raise ValueError("Live dispatch requires --expect, --isolated-host and no offline fixture overrides")
        if "skills" in adapters and not interactive:
            raise ValueError("Live standalone plan approval requires an interactive terminal")
        if not plan["codex_sha256"] or not os.access(Path.home() / ".local/bin/codex", os.X_OK):
            raise ValueError("Install the standalone Codex client before live execution")
    if "task" in adapters:
        launcher = plan["task_runtime"]["launcher"]
        if launcher is None:
            raise ValueError("Set AI_CONFIG_WALLET_V1_ROOT to the built, pinned Wallet v1 checkout before preview")
        node = shutil.which("node")
        version = (Path(launcher).parents[1] / "ai-runner/.nvmrc").read_text().strip()
        if not node or subprocess.check_output([node, "-v"], timeout=10, text=True).strip() != "v" + version:
            raise ValueError(f"Put Node {version} on PATH for task variants")
    image = plan["shared"]["environment"]["image"]
    if delivery_checks.resolve_image(image) != image:
        raise ValueError("Local JDK image drifted")
    if live:
        java_delivery.preflight(image)
    return login() if live else None, delivery_checks._local_docker(os.devnull)[-1]


def attempt(root, batch, entry, auth, endpoint, approve):
    plan = batch["plan"]
    variant = plan["variants"][entry["variant"]]
    config = plan["config"]
    directory, row = begin(root, batch, entry)
    binding = prepare(directory, linked=False)
    guidance = directory / "guidance"
    selection = {key: variant[key] for key in ("adapter", "parallelism", "requested")}
    has_task = any(v["adapter"] == "task" for v in plan["variants"].values())
    runtime = runtime_inputs(has_task)
    task_pin = runtime.get("task_runtime")
    if (case_inputs(binding, config) != plan["shared"]
            or variant_inputs(guidance, selection, plan["shared"], runtime=task_pin) != variant
            or digest(runtime) != plan["runtime_sha256"]
            or git(binding.project, "status", "--porcelain", "--untracked-files=all")):
        raise ValueError("Frozen experiment inputs drifted before dispatch")
    offline = batch["mode"] == "offline"
    budget = config["budgets"]
    started = time.monotonic()
    deadline = started + budget["attempt_seconds"]
    if variant["adapter"] == "task":
        result = launch_task(directory, binding, variant, auth, deadline, endpoint, offline, plan["codex_sha256"],
                             runner=Path(task_pin["launcher"]))
    else:
        fixture = config.get("fixtures", {}).get(entry["id"], "reference") if offline else None
        if offline:
            def approve(plan_text, until):
                return {"independent_review": "pass", "approved": fixture != "denied", "handoff_sha256": digest(plan_text)}
        result = run_codex(directory, binding, variant, auth, deadline, budget["call_seconds"], approve, fixture,
                           (config["environment"]["image"], endpoint), plan["codex_sha256"])
    elapsed = time.monotonic() - started
    if tree_hash(guidance) != variant["guidance_sha256"]:
        raise ValueError("Participant guidance changed during execution")
    freeze(directory, row, result, elapsed)
    checkpoint(root, batch)
    return row


def run(config, destination, *, live, expected, isolated_host, interactive, approve):
    plan = preview(config)
    auth, endpoint = preflight(plan, live, expected, isolated_host, interactive)
    root = private_root(destination, create=True)
    policy = config["retry"]
    with writer(root):
        batch = start(root, plan, "live" if live else "offline")
        for original in plan["matrix"]:
            entry = original
            for number in range(policy["limit"] + 1):
                row = attempt(root, batch, entry, auth, endpoint, approve)
                if row["uncertain"] or row["workflow"]["stop"] == "interrupted":
                    return
                if row["workflow"]["stop"] not in policy["on"]:
                    break
                entry = {**original, "retry_of": original["id"], "id": f"{original['id']}-retry{number + 1}"}
        grade(root, batch)
