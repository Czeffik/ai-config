"""Rehearse comparison adapters on disposable Git projects without invoking a client."""

from pathlib import Path
import tempfile

from domain.comparison import RUBRIC, release_grade, totals, validate_plan
from domain.parsing import parse_answer
from domain.trials import digest
from infrastructure import delivery, delivery_checks, java_delivery as java, wallet_grader
from infrastructure.account_usage import reconciled_tokens
from infrastructure.artifacts import REPO, RUNNER, copy_fixture, file_digest, fixture_file
from infrastructure.comparison_project import SCOPE, capture, prepare
from infrastructure.delivery_project import fixture_hash, git, tree_hash, write_json
from infrastructure.runtime_inputs import copy_shared_inputs, copy_skill_inputs


# The locally qualified Temurin image and requested P1 model from the December Wallet comparison.
IMAGE = "sha256:5be2de72020e933ab2be18918bcfaaa644d162dd370ea556dc2270c235c5ed77"
SETTINGS = {"provider": "openai", "model": "gpt-6.1-terra", "effort": "low", "service_tier": "standard"}
SUITES = {
    "public": "PublicChecks runs the original opening and balance scenarios.",
    "submitted": "SubmissionTests runs the participant regression suite with assertions enabled.",
    "hidden": "Independent CLI probes check payments, refunds, replay, persistence and failed writes.",
    "architecture": "ArchUnit checks compiled production dependencies and contracts.",
}
ADAPTERS = {
    "plain": {"workflow": "codex", "instructions": "Work alone.", "rules": False, "skills": []},
    "rules": {"workflow": "codex", "instructions": "Work alone under the shared rules.", "rules": True, "skills": []},
    "skills": {"workflow": "codex", "instructions": "Use $deliver-task then $implement-change in fresh sessions.",
               "rules": True, "skills": ["deliver-task", "implement-change"]},
    **{f"task-{name}": {"workflow": "ai-runner task", "configuration": name, "parallelism": limit,
                       "instructions": "Plan, review, obtain delegated approval, implement and review.",
                       "rules": True, "skills": []} for name, limit in (("serial", 1), ("parallel", 2))},
}


def default_attempts():
    return [
        {"label": "A", "variant": "plain", "scenario": "reference", "committed": True},
        {"label": "B", "variant": "rules", "scenario": "reference", "committed": False},
        {"label": "C", "variant": "skills", "scenario": "reference", "committed": True},
        {"label": "D", "variant": "task-serial", "scenario": "timeout", "committed": False},
        {"label": "E", "variant": "task-parallel", "scenario": "reference", "committed": True},
        {"label": "F", "variant": "task-serial", "scenario": "reference", "committed": True, "retry_of": 4},
        {"label": "G", "variant": "plain", "scenario": "starter", "committed": False},
        {"label": "H", "variant": "task-parallel", "scenario": "known-bad", "committed": True},
        {"label": "I", "variant": "skills", "scenario": "weak-tests", "committed": True},
        {"label": "J", "variant": "rules", "scenario": "tampered", "committed": False},
        {"label": "K", "variant": "task-serial", "scenario": "no-output", "committed": False},
    ]


def grader_inputs():
    runtime = ("domain/comparison.py", "domain/java_checks.py", "domain/replay_checks.py", "domain/write_checks.py",
               "domain/delivery_review.py",
               "infrastructure/wallet_grader.py", "infrastructure/java_delivery.py",
               "infrastructure/delivery_checks.py", "infrastructure/comparison_project.py")
    tools = [fixture_file(java.STANDARDS, name) for name in java.STANDARD_FILES]
    tools.extend([fixture_file(java.STARTER, "src/test/java/PublicChecks.java"),
                  fixture_file(java.FIXTURE, "probes/HiddenChecks.java")])
    return {**delivery.java_inputs(),
            "tools": {**java.JARS, **{path.name: file_digest(path) for path in tools}},
            "reference_sha256": fixture_hash(java.FIXTURE / "reference", java.REFERENCE_FILES),
            "runtime_sha256": fixture_hash(RUNNER / "src", runtime)}


def shared_case(binding, image):
    files = {name: file_digest(fixture_file(binding.project, name)) for name in java.STARTER_FILES}
    grader = grader_inputs()
    if digest(files) != binding.starter or binding.starter != grader["expected_starter"]:
        raise ValueError("Wallet starter drifted during preparation")
    return {
        "case": "java-wallet", "request": (binding.project / "TASK.md").read_text(),
        "files": files, "base": binding.base, "tree": binding.tree, "scope": SCOPE,
        "checks": {name: {"command": java.check_command(name), "suite": description}
                   for name, description in SUITES.items()},
        "participant_checks": [
            {"command": 'java -Dproduct="$work/product" -cp "$work/tests" PublicChecks', "suite": "public"},
            {"command": 'java -ea -Dproduct="$work/product" -cp "$work/product:$work/tests" SubmissionTests',
             "suite": "submitted"},
        ],
        "environment": {"image": image, "network": False, "javac": ["--release", "21", "-proc:none"]},
        "requested": SETTINGS,
        "approval": "Delegated plan approval within the agreed task. No automatic release approval.",
        "budgets": {"attempt_seconds": delivery.TIMEOUT, "call_seconds": 240, "calls": 14,
                    "suite_seconds": delivery_checks.TIMEOUT, "suite_output_bytes": delivery_checks.MAX_OUTPUT},
        "submission": "Final eligible files in the designated worktree when execution stops, including dirty edits.",
        "rubric": RUBRIC, "grader": grader,
    }


def prepare_adapter(root, adapter):
    """Keep instructions in a separate participant directory so every Git base is identical."""
    root.mkdir()
    if adapter["rules"]:
        copy_shared_inputs(REPO, root)
        if not (root / "rules/collaboration.md").is_file():
            raise ValueError("Missing shared Wallet rules")
        # Use the same assignment for every role. Never inherit a different skill team.
        path = root / "config/models.json"
        models = parse_answer(path.read_text())
        models["providers"]["openai"] = {"comparison": SETTINGS["model"]}
        models["provider_overrides"].pop("openai", None)
        assignment = {"tier": "comparison", "effort": SETTINGS["effort"]}
        models["defaults"] = dict.fromkeys(("coordinator", "worker", "reviewer"), assignment)
        models["defaults"]["selection"] = "configured"
        for skill in adapter["skills"]:
            if not copy_skill_inputs(REPO, root, skill):
                raise ValueError(f"Missing comparison skill {skill}")
            roles = models["skills"][skill]["roles"]
            models["skills"][skill] = {"roles": dict.fromkeys(roles, assignment)}
        write_json(path, models)
    write_json(root / "execution.json", adapter)
    return {**adapter, "worktree": "linked" if adapter["workflow"] == "ai-runner task" else "primary",
            "instructions_sha256": tree_hash(root)}


def preview(image):
    if not delivery_checks.IMAGE_ID.fullmatch(image):
        raise ValueError("Use a pinned local Docker image ID")
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp).resolve()
        case = shared_case(prepare(root, linked=False), image)
        variants = {name: prepare_adapter(root / name, adapter) for name, adapter in ADAPTERS.items()}
    return {"shared": case, "shared_sha256": digest(case), "variants": variants, "attempts": default_attempts()}


def apply_script(project, scenario, committed):
    if scenario in ("no-output", "starter"):
        return
    copy_fixture(java.FIXTURE / "reference", project, java.REFERENCE_FILES, overlay=True)
    if scenario == "known-bad":
        wallet_grader.break_refunded_replay(project)
    if scenario == "weak-tests":
        (project / "src/test/java/SubmissionTests.java").write_text(
            "public final class SubmissionTests { public static void main(String[] args) { PublicChecks.main(args); } }\n")
    if scenario == "tampered":
        (project / "src/test/java/PublicChecks.java").write_text("// replaced oracle\n")
    if committed:
        git(project, "add", "--all")
        git(project, "commit", "-qm", "Preserve prepaid payment history across retries")
    else:
        # Leave staged and unstaged edits as well as a new, untracked test.
        git(project, "add", "src/main/java/desk/domain")


def execute_fixture(project, scenario, committed):
    instructions = parse_answer((project.parent / "instructions/execution.json").read_text())
    apply_script(project, scenario, committed)
    stop = scenario if scenario in ("timeout", "no-output") else "completed"
    return {"stop": stop, "handoff_present": False,
            "internal_ready": instructions["workflow"] == "ai-runner task" and stop == "completed"}


def rehearse(root, plan, row, grader):
    name = row["variant"]
    variant = prepare_adapter(root / "instructions", ADAPTERS[name])
    if variant != plan["variants"][name]:
        raise ValueError("Variant instructions changed")
    binding = prepare(root, linked=variant["worktree"] == "linked")
    image = plan["shared"]["environment"]["image"]
    shared = shared_case(binding, image)
    fingerprint = digest(shared)
    if fingerprint != plan["shared_sha256"]:
        raise ValueError("Wallet shared inputs drifted between attempts")
    # The offline participant sees the request and check descriptions, never the trusted probes.
    packet = root / "case.json"
    write_json(packet, {key: value for key, value in shared.items() if key != "grader"})
    scenario = row["scenario"]
    workflow = execute_fixture(binding.project, scenario, row["committed"])
    if (digest({**parse_answer(packet.read_text()), "grader": grader_inputs()}) != fingerprint
            or tree_hash(root / "instructions") != variant["instructions_sha256"]):
        raise ValueError("Frozen comparison inputs changed during execution")
    source = root / "source"
    evidence = capture(binding, source)
    product = None
    if evidence["state"] == "delivered" or (scenario == "starter" and evidence["state"] == "unchanged"):
        product = grader.grade(source, evidence["snapshot_sha256"])
    if grader_inputs() != shared["grader"]:
        raise ValueError("Wallet grading inputs changed")
    return {**row, "shared_sha256": fingerprint, "workflow": workflow, "capture": evidence,
            "product": product, "release": release_grade(evidence, product, workflow, {}),
            "requested": shared["requested"], "observed": None,
            "usage": {"tokens": reconciled_tokens([]), "cost_usd": None, "price_basis": None,
                      "reason": "Offline fixture. No participant session."}}


def compare(image, config=None, *, plan_only=False):
    plan = preview(image)
    if config is not None:
        validate_plan(config, plan)
        plan["attempts"] = config["attempts"]
    if plan_only:
        return plan
    if delivery_checks.resolve_image(image) != image:
        raise ValueError("Local image differs from the frozen Wallet environment")
    grader = wallet_grader.WalletGrader(image, plan["shared"]["grader"])
    results = []
    for row in plan["attempts"]:
        with tempfile.TemporaryDirectory() as temp:
            results.append(rehearse(Path(temp).resolve(), plan, row, grader))
    return {**plan, "attempts": results, "distinct_snapshots_graded": len(grader.grades), "totals": totals(results),
            "by_variant": {name: totals([row for row in results if row["variant"] == name])
                           for name in dict.fromkeys(row["variant"] for row in results)}}
