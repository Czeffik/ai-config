"""Dispatch the inspected matrix once and journal every original and explicit retry."""

from pathlib import Path
import os
import stat
import tempfile
import time

from domain.trials import digest
from domain.experiment import is_wallet
from domain.continuation import reservation
from infrastructure import delivery_checks, java_delivery
from infrastructure.comparison_project import prepare
from infrastructure.delivery_project import git, tree_hash, write_json
from infrastructure.experiment_codex import check_client, check_reads, phases, run_codex
from infrastructure.experiment_dialogue import Dialogue
from infrastructure.experiment_launcher import launch_task
from infrastructure.experiment_plan import (
    case_inputs, prepare_guidance, runtime_inputs, task_configuration, variant_inputs,
)
from infrastructure.experiment_store import begin, checkpoint, freeze, grade, private_root, start, writer
from infrastructure.experiment_task_runtime import resolve_task_image
from infrastructure.codex_client import login
from infrastructure.grade_adapter import verify_graders
from infrastructure.python_grader import qualify
from infrastructure.experiment_store import read_batch


def preflight(plan, live, expected, isolated_host, interactive, destination, operator=None):
    if expected is not None and expected != plan["plan_sha256"]:
        raise ValueError("Experiment drifted from the inspected plan")
    adapters = {plan["variants"][entry["variant"]]["adapter"] for entry in plan["matrix"]}
    responder = plan["shared"].get("operator", {}).get("responder") if live else None
    if operator != responder or (responder and not interactive):
        raise ValueError("Operator assistance requires the configured --operator and a live terminal")
    if live:
        if not expected or not isolated_host or "fixtures" in plan["config"]:
            raise ValueError("Live dispatch requires --expect, --isolated-host and no offline fixture overrides")
        if adapters - {"task"}:
            # Avoid overlapping the explicit project grant with the broad :slash_tmp deny.
            root = destination.resolve()
            if any(path.exists() and path.samefile("/tmp") for path in (root, *root.parents)):
                raise ValueError("Use a private live experiment directory outside /tmp and its aliases, including /private/tmp")
        if "skills" in adapters and plan["shared"]["approval"]["skills_plan"] == "human" and not interactive:
            raise ValueError("Live standalone plan approval requires an interactive terminal")
        if adapters - {"task"} and (not plan["codex_sha256"] or not os.access(Path.home() / ".local/bin/codex", os.X_OK)):
            raise ValueError("Install the standalone Codex client before live execution")
    verify_graders(plan)
    for spec in plan["config"]["graders"]:
        if "python" in spec:
            qualify(spec)
    if not is_wallet(plan["config"]):
        return login() if live else None, None
    environment = plan["shared"]["environment"]
    if "task" in adapters:
        with tempfile.TemporaryDirectory(dir=destination.resolve().parent) as temp:
            # The primary starter sets modes explicitly. A linked checkout inherits the caller's umask.
            binding = prepare(private_root(Path(temp)), linked=True)
            for name in java_delivery.STARTER_FILES:
                mode = stat.S_IMODE((binding.project / name).stat().st_mode)
                if mode != 0o644:
                    raise ValueError(f"Git created a Wallet worktree file with mode {mode:04o}. Expected 0644. "
                                     "Use umask 022 for the experiment and keep the run directory owner-only.")
            runtime = plan["task_runtime"]
            if runtime["launcher"] is None:
                raise ValueError("Build the current checkout's task launcher and put the pinned Node version on PATH")
            if resolve_task_image(environment["task_image"]) != environment["task_image"]:
                raise ValueError("Local task checker image drifted")
            if live:
                variant = next(v for v in plan["variants"].values() if v["adapter"] == "task")
                task_configuration(runtime, binding, variant["recipe"], variant["launcher"], login=True)
    if delivery_checks.resolve_image(environment["image"]) != environment["image"]:
        raise ValueError("Local grading image drifted")
    if live:
        java_delivery.preflight(environment["image"])
    return login() if live and adapters - {"task"} else None, delivery_checks._local_docker(os.devnull)[-1]


def qualify_codex(root, plan):
    """Exercise each distinct standalone profile at the chosen location before the first attempt."""
    checked = {}
    for entry in plan["matrix"]:
        variant = plan["variants"][entry["variant"]]
        adapter = variant["adapter"]
        if adapter == "task" or adapter in checked:
            continue
        check_client(plan["codex_sha256"])
        with tempfile.TemporaryDirectory(dir=root) as temp:
            binding = prepare(Path(temp), source=plan.get("config", {}).get("input"))
            guidance = Path(temp) / "guidance"
            prepare_guidance(guidance, adapter, variant["requested"])
            checked[adapter] = phases(adapter)
            for phase in checked[adapter]:
                check_reads(binding, guidance, adapter, phase)
    if checked:
        write_json(root / "codex-preflight.json", {"verified_reads": checked})


def attempt(root, batch, entry, auth, endpoint, approve, respond, answers):
    plan = batch["plan"]
    variant = plan["variants"][entry["variant"]]
    config = plan["config"]
    directory, row = begin(root, batch, entry)
    binding = prepare(directory, source=config["input"])
    guidance = directory / "guidance"
    selection = {key: variant[key] for key in ("adapter", "parallelism", "requested", "planning_mode") if key in variant}
    has_task = any(v["adapter"] == "task" for v in plan["variants"].values())
    runtime = runtime_inputs(has_task, is_wallet(config))
    task_pin = runtime.get("task_runtime")
    if (digest(runtime) != plan["runtime_sha256"] or case_inputs(binding, config) != plan["shared"]
            or variant_inputs(guidance, selection, plan["shared"], runtime=task_pin, binding=binding) != variant
            or git(binding.project, "status", "--porcelain", "--untracked-files=all")):
        raise ValueError("Frozen experiment inputs drifted before dispatch")
    verify_graders(plan)
    offline = batch["mode"] == "offline"
    budget = config["budgets"]
    started = time.monotonic()
    deadline = started + budget["attempt_seconds"]
    default = "reference" if is_wallet(config) else "git"
    fixture = config.get("fixtures", {}).get(entry["id"], default) if offline else None
    dialogue = None
    if "operator" in config and variant["adapter"] in ("skills", "task"):
        dialogue = Dialogue(directory, config["operator"], respond, answers, started)
    if variant["adapter"] == "task":
        def verify_runtime():
            if digest(runtime_inputs(True, True)) != plan["runtime_sha256"]:
                raise ValueError("Frozen task runtime changed before invocation")
        result = launch_task(directory, binding, variant, deadline, fixture, runtime=task_pin,
                             verify_runtime=verify_runtime, dialogue=dialogue)
    else:
        if offline:
            def approve(plan_text, review, until):
                return {"approved": fixture != "denied", "handoff_sha256": digest(plan_text)}
        checks = (config["environment"]["image"], endpoint) if is_wallet(config) else None
        result = run_codex(directory, binding, variant, auth, deadline, budget["call_seconds"], approve, fixture,
                           checks, plan["codex_sha256"], dialogue=dialogue)
    elapsed = time.monotonic() - started
    if dialogue is not None and dialogue.events:
        row.update(dialogue=dialogue.summary(), decision_seconds=dialogue.wait)
    if tree_hash(guidance) != variant["guidance_sha256"]:
        raise ValueError("Participant guidance changed during execution")
    freeze(directory, row, result, elapsed, config)
    checkpoint(root, batch)
    return row


def run(plan, destination, credentials, *, live, approve, respond, original=None):
    config = plan["config"]
    auth, endpoint = credentials
    if not live and is_wallet(config):
        def respond(ref, questions, deadline):
            if questions == ["What must a refunded replay return?"]:
                return {"ref": ref, "kind": "business", "answer": "Return refunded without changing the wallet.",
                        "source": "TASK.md, Pay once and Refund once"}
            return None
    answers = {}
    root = private_root(destination, create=True)
    policy = config["retry"]
    with writer(root):
        if live:
            qualify_codex(root, plan)
        batch = start(root, plan, "live" if live else "offline", original)
        for scheduled in plan["matrix"]:
            if original is not None:
                with writer(original):
                    checkpoint(original, reservation(read_batch(original), batch, scheduled))
            entry = scheduled
            for number in range(policy["limit"] + 1):
                row = attempt(root, batch, entry, auth, endpoint, approve, respond, answers)
                if row["uncertain"] or row["workflow"]["stop"] == "interrupted":
                    return False
                if row["workflow"]["stop"] not in policy["on"]:
                    break
                entry = {**scheduled, "retry_of": scheduled["id"], "id": f"{scheduled['id']}-retry{number + 1}"}
        grade(root, batch)
    return True
