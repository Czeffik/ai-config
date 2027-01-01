"""Resolve the trusted case, actual guidance, fixed check commands and role assignments."""

import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

from domain.comparison import RUBRIC
from domain.experiment import ACCESS_BLOCKED, expand_block, is_wallet
from domain.parsing import parse_answer
from domain.trials import digest
from infrastructure import delivery_checks, java_delivery as java
from infrastructure.artifacts import REPO, RUNNER, file_digest, fixture_file
from infrastructure.comparison_project import SCOPE, prepare, project_files
from infrastructure.delivery_project import tree_hash, write_json
from infrastructure.experiment_codex import EXPERIMENT_ACCESS_BLOCKED
from infrastructure.experiment_task_runtime import task_env, task_runtime, task_source
from infrastructure.grade_adapter import grader_implementation
from infrastructure.python_grader import exclude_plugin
from infrastructure.runtime_inputs import copy_shared_inputs, copy_skill_inputs
from infrastructure.wallet_check import REPLAY_OBSERVER_FILES
from infrastructure.wallet_grader import grader_inputs
from infrastructure.wallet_runner_checks import recipe_checks


SUITES = {
    "public": "PublicChecks runs the original opening and balance scenarios.",
    "submitted": "SubmissionTests runs the participant regression suite with assertions enabled.",
    "hidden": "Independent CLI probes check payments, refunds, replay, persistence and failed writes.",
    "architecture": "ArchUnit checks compiled production dependencies and contracts.",
}
ADAPTERS = {
    "plain": {"instructions": "Work alone.", "rules": False, "skills": []},
    "rules": {"instructions": "Work alone under the shared rules.", "rules": True, "skills": []},
    "skills": {"instructions": "Use $deliver-task then $implement-change in fresh sessions.",
               "rules": True, "skills": ["deliver-task", "implement-change"]},
    "task": {"rules": True, "skills": []},
}


ROLES = ("planner", "detailPlanner", "planReviewer", "implementer", "corrector", "codeReviewer",
         "finalReviewer", "testDrafter", "subjectDrafter")


def prepare_guidance(directory, adapter, requested):
    directory.mkdir()
    if adapter in ("plain", "task"):
        return
    copy_shared_inputs(REPO, directory)
    if not (directory / "rules/collaboration.md").is_file():
        raise ValueError("Missing shared Wallet rules")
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


def planning_scope(files):
    """Declare the known Wallet boundaries without granting edit access to any file."""
    groups = {}
    for path in files:
        if path.endswith(".md"):
            subjects = ("documents",)
        elif path.startswith("src/test/"):
            subjects = ("code", "complete-flow")
        elif "/desk/domain/" in path:
            subjects = ("code", "domain")
        elif "/desk/infrastructure/" in path:
            subjects = ("code", "adapter")
        else:
            subjects = ("code", "entry-point")
        groups.setdefault(subjects, []).append(path)
    return [{"subjects": list(subjects), "files": paths} for subjects, paths in groups.items()]


def task_recipe(shared, variant):
    budget = shared["budgets"]
    model = {k: variant["requested"][k] for k in ("model", "effort")}
    commands, environment = recipe_checks(shared["environment"]["task_image"])
    return {"setup": [], "checks": commands, "environment": environment, "models": dict.fromkeys(ROLES, model),
            "scope": planning_scope(shared["files"]), "editPolicy": wallet_edit_policy(),
            **({"planningMode": variant["planning_mode"]} if "planning_mode" in variant else {}),
            "commitSubject": "title", "testDraft": False,
            "maxCalls": budget["task_calls"], "timeoutSeconds": budget["call_seconds"],
            "parallel": variant["parallelism"], "planRevisions": 1, "corrections": 2,
            **({"maxTokens": budget["task_token_threshold"]} if budget["task_token_threshold"] is not None else {})}


def wallet_edit_policy():
    return {"files": list(SCOPE["editable"]),
            "trees": [{"root": root, "extension": ".java"} for root in SCOPE["java_roots"]],
            "readOnly": list(SCOPE["immutable"])}


def participant_request(shared):
    packet = {key: shared[key] for key in ("scope", "participant_checks", "submission", "rubric", "planning_context")}
    return (shared["request"] + "\nUse only the supplied project. No external services. "
            "Commands and release requirements follow. Only public and submitted checks are available to you.\n"
            + json.dumps(packet, sort_keys=True))


def task_launcher(runtime):
    path = "config/models.json"
    models = task_source(runtime, path)
    return {"revision": runtime["revision"], "path": path, "digest": "sha256:" + hashlib.sha256(models).hexdigest()}


def task_configuration(runtime, binding, recipe, launcher, *, login=False):
    """Resolve the current CLI's recipe from the same relative path used for dispatch."""
    if runtime["launcher"] is None:
        return None
    directory = binding.project.parent / "task"
    directory.mkdir(exist_ok=True)
    path = directory / "recipe.json"
    write_json(path, recipe)
    operation = ["doctor"] if login else ["preview", "--recipe"]
    result = subprocess.run(
        [runtime["launcher"], "--json", "task", *operation, "--config", str(path)],
        cwd=binding.project, env=task_env(runtime["node"]), stdin=subprocess.DEVNULL,
        capture_output=True, timeout=30, text=True,
    )
    if result.returncode:
        raise ValueError("Current task recipe or native runtime preflight failed")
    data = parse_answer(result.stdout)
    project = data["project"]
    controls = set(project) - {"origins", "policy", "recipePath"}
    if ({key: project[key] for key in controls} != recipe or data["team"] != recipe["models"]
            or data["launcher"] != launcher or data["base"] != binding.base or data["repo"] != str(binding.project)
            or project["recipePath"] != "../task/recipe.json" or not project["policy"]
            or set(project["origins"]) != set(ROLES) or login and data.get("login") is not True):
        raise ValueError("Resolved task recipe, settings, launcher or source differed from the experiment")
    return {"project": project, "team": data["team"], "launcher": data["launcher"],
            **({} if login else {"settings": data["settings"]})}


def variant_inputs(directory, variant, shared, *, runtime=None, binding=None):
    adapter = variant["adapter"]
    task = adapter == "task"
    prepare_guidance(directory, adapter, variant["requested"])
    capability = ADAPTERS[adapter]
    prompt = participant_request(shared) if "planning_context" in shared else shared["request"]
    if task:
        prompt += ("\nFor the first increment that changes a boundary, state how that boundary will be verified "
                   "and who owns each production edit needed for that verification. Keep each increment buildable. "
                   "Verify domain behavior before integrating real adapters and entry points. Treat the starter "
                   "inventory and recipe scope as context. List only the exact authorized edits for each step.")
    if "operator" in shared and adapter in ("task", "skills"):
        prompt += ("\nDecide routine technical details yourself. Raise only unresolved business choices for the "
                   "operator. Identify missing evidence or conflicting guidance separately.")
    if adapter == "skills" and shared["approval"]["skills_plan"] == "delegated":
        capability = {**capability, "skills": ["define-task", "implement-change"],
                      "instructions": "Use $define-task, independent review and delegated plan approval before "
                                      "$implement-change in a fresh session."}
    if not task:
        marker = ACCESS_BLOCKED if "planning_context" in shared else EXPERIMENT_ACCESS_BLOCKED
        prompt += "\n" + capability["instructions"]
        prompt += "\nBefore reporting a read restriction, try cat with the required file's absolute path. "
        if adapter == "skills":
            prompt += (f"If access still blocks planning or review, put {marker} in a separate blocking "
                       f"list entry. If it blocks implementation, put {marker} alone on the first line.")
        else:
            prompt += f"If access still blocks the work, put {marker} alone on the first line of your answer."
    material = {**variant, "prompt": prompt, "guidance_sha256": tree_hash(directory),
                "rules": capability["rules"], "skills": capability["skills"],
                "worktree": "linked" if task else "primary",
                "recipe": task_recipe(shared, variant) if task else None}
    if adapter == "skills":
        material["skills_plan"] = shared["approval"]["skills_plan"]
    if task:
        launcher = task_launcher(runtime)
        material.update(launcher=launcher, task_settings=task_configuration(
            runtime, binding, material["recipe"], launcher,
        ))
    return {**material, "variant_sha256": digest(material)}


def _wallet_case(binding, config):
    files = {name: file_digest(fixture_file(binding.project, name)) for name in java.STARTER_FILES}
    grader = grader_inputs()
    if digest(files) != binding.starter or binding.starter != grader["expected_starter"]:
        raise ValueError("Wallet starter drifted during preparation")
    case = {
        "case": "java-wallet", "request": (binding.project / "TASK.md").read_text(),
        "files": files, "base": binding.base, "tree": binding.tree, "scope": SCOPE,
        "checks": {name: {"command": java.check_command(name), "suite": description}
                   for name, description in SUITES.items()},
        "participant_checks": [
            {"command": 'java -Dproduct="$work/product" -cp "$work/tests" PublicChecks', "suite": "public"},
            {"command": 'java -ea -Dproduct="$work/product" -cp "$work/product:$work/tests" SubmissionTests',
             "suite": "submitted"},
        ],
        "environment": {**config["environment"], "javac": ["--release", "21", "-proc:none"]},
        "budgets": {**config["budgets"], "suite_seconds": delivery_checks.TIMEOUT,
                    "suite_output_bytes": delivery_checks.MAX_OUTPUT},
        "submission": "Final eligible files in the designated worktree when execution stops, including dirty edits.",
        "rubric": RUBRIC, "grader": grader,
    }
    if "operator" in config:
        case["operator"] = config["operator"]
    case["planning_context"] = {
        "verification": "The two supplied offline commands are the complete CI for this fixture. "
                        "The standard checker uses Temurin JDK 25 with javac --release 21 and -proc:none. "
                        "The external grader owns hidden behavior, architecture and mutation checks. "
                        "Provide executable maintained regression and architecture checks in SubmissionTests "
                        "using the Java standard library.",
        "architecture": "SubmissionTests must check the production architecture on every run, including new classes. "
                        "Reject classes outside the allowed packages except desk.Main, domain dependencies on "
                        "adapters or I/O, and direct CLI dependencies on storage or WalletPort. Reject dependency "
                        "cycles between packages, including subpackages of the same layer. A one-way dependency "
                        "between CLI subpackages is allowed. The supplied JDK includes jdeps.",
        "history": "In the domain, opening credit equals the balance plus all still-paid amounts. "
                   "Each refund must fit independently. The same credit can be spent and refunded many times. "
                   "Test a balance of 40 cents and a historical refund of 45 cents. This history is corrupt "
                   "with no other payments and valid with 5 cents still paid. Translate invalid stored history "
                   "to storage-error at the adapter and preserve the original bytes.",
        "write_failure": "In SubmissionTests, deny updates to an existing regular wallet with history by "
                         "removing write access on its private temporary directory. Expect storage-error, "
                         "unchanged bytes and no leftover files. Restore permissions in finally, then retry "
                         "and replay the same command and verify balance and history. Report any skip. "
                         "A skipped or unenforced denial is unverified. A missing parent tests creation only.",
        "replay": 'Launch the CLI from SubmissionTests using java on PATH with -cp System.getProperty("product") '
                  'and desk.Main, as PublicChecks does. An absolute Java path bypasses observation. '
                  'By the final step, replay the original pay after refund even when the remaining balance '
                  'is below the payment. Assert exit 0, refunded on stdout, empty stderr and unchanged bytes. '
                  'If submitted checks say "Refunded CLI replay not observed", check the launcher and the '
                  'replay assertion before final review. Earlier domain-only steps can proceed.',
        "check_inputs": "src/test/java/PublicChecks.java is an existing read-only check input. "
                        "src/test/java/SubmissionTests.java is the missing required check input. "
                        "Include the missing file in the first increment that runs the supplied checks.",
        "planning": "The request starts with the complete TASK.md. Use the starter contract below even when "
                    "a step has only a subset of files. Describe dependencies as planned contracts. "
                    "Implementation and verification of prior steps happen after planning and approval. "
                    "Independent review is a separate phase.",
        "starter_readme": (binding.project / "README.md").read_text(),
        "starter_port": "WalletPort loads an optional Wallet with load() and persists a Wallet with save(Wallet). "
                        "The port belongs to the domain. The current assigned files supersede the starter after edits.",
    }
    return {**case, "approval": config["approval"], "retry": config["retry"], "price": config["price"]}


def case_inputs(binding, config):
    grading = {"specs": config["graders"], "plugins": config.get("plugins", {}),
               "implementation": grader_implementation(config)}
    if is_wallet(config):
        case = _wallet_case(binding, config)
        grading["wallet"] = case["grader"]
        if binding.base != config["input"]["revision"]:
            raise ValueError("Wallet starter revision changed")
    else:
        files = project_files(binding.project)
        if digest(files) != binding.starter:
            raise ValueError("Selected Git input changed")
        for grader in config["graders"]:
            if "python" in grader:
                exclude_plugin(binding.project, Path(config["definition_path"]).parent, grader)
        case = {"case": config["task"], "request": config["prompt"], "files": files,
                "base": binding.base, "tree": binding.tree, "rubric": {"version": digest(grading)},
                **{k: config[k] for k in ("environment", "budgets", "approval", "retry", "price")}}
    return {**case, "grader": grading, "input": config["input"], "task": config["task"]}


def runtime_inputs(task, wallet):
    source_paths = [RUNNER / "evaluate.py", *(RUNNER / "src").rglob("*.py")]
    sources = {str(path.relative_to(REPO)): file_digest(path) for path in source_paths}
    fixtures = ["wallet_codex_stub.py"]
    if wallet:
        fixtures.append("wallet_scripts.py")
    if task:
        fixtures.append("wallet_role_stub.py")
    for path in fixtures:
        sources[path] = file_digest(RUNNER / "tests/fixtures" / path)
    for name in REPLAY_OBSERVER_FILES if wallet else ():
        path = fixture_file(java.STANDARDS, name)
        sources[str(path.relative_to(REPO))] = file_digest(path)
    if task:
        sources["offline_transport"] = file_digest(fixture_file(REPO, "ai-runner/tests/fixtures/project-offline.mjs"))
        sources["task_runtime"] = task_runtime()
    return sources


def preview(config):
    expanded = expand_block(config)
    task = any(v["adapter"] == "task" for v in expanded["variants"].values())
    runtime = runtime_inputs(task, is_wallet(config))
    task_pin = runtime.get("task_runtime")
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp).resolve()
        binding = prepare(root, source=config["input"])
        shared = case_inputs(binding, config)
        variants = {name: variant_inputs(root / f"arm-{i}", v, shared, runtime=task_pin, binding=binding)
                    for i, (name, v) in enumerate(expanded["variants"].items())}
    standalone = any(v["adapter"] != "task" for v in variants.values())
    client = Path.home() / ".local/bin/codex"
    if "definition_path" in config:
        expanded["report_owner"] = str(Path(config["definition_path"]).parent)
    plan = {**expanded, "config": config, "shared": shared, "variants": variants,
            "codex_sha256": file_digest(client) if standalone and client.is_file() else None,
            "shared_sha256": digest(shared), "grader_sha256": digest(shared["grader"]),
            "price_sha256": digest(shared["price"]), "runtime_sha256": digest(runtime), "task_runtime": task_pin}
    return {**plan, "plan_sha256": digest(plan)}
