"""Stage pinned release previews and read existing measurements without publishing."""
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import uuid

from domain.delivery_review import PROCESS_CRITERIA
from domain.metric_fields import thaw_metrics
from domain.parsing import parse_answer
from domain.report_data import decode
from domain.shuttle_pairs import claim, pair_results, requested, require, scenario, summarize
from infrastructure import delivery_checks
from infrastructure.delivery_review import read_review
from infrastructure.workflow_import import _commit as verify_commit, _export_delivery, _trusted_checks
from infrastructure.artifacts import REPO, SUITE, copy_fixture, file_digest
from infrastructure.workflow_prepare import BASE_FILES, CASE, CASE_DIR, PROJECT_DIR, _commit, case_inputs, git

HISTORICAL_REPORT = "42d9b338d64552a47e46269a027bade888be1b9d:tests/evals/latest.json"
BASE = "10ce6a241d59ecc97e6745864b4ffdfc84ea15ca"
PROTOCOL = SUITE / "shuttle-protocol.md"
MATRIX = SUITE / "shuttle-matrix.json"
MATRIX_HASH = "4fa106379f6f2b1b08d5cfdd4a367bdb579cccbefa8972e58f278af733c7c6d7"
IMAGE = "sha256:cdb18f199a08339bec8793e16f9c38251d7b91fd1dcf76461279f78aaf069cad"


def preview():
    require(file_digest(MATRIX) == MATRIX_HASH, "Changed experiment design")
    design = parse_answer(MATRIX.read_text())
    for revision in design["revisions"].values():
        for path, oid in design["shared_git_objects"].items():
            require(git(REPO, "rev-parse", f"{revision}:{path}") == oid, "Mismatched fixture")
    require(not git(REPO, "status", "--porcelain", "--untracked-files=all", "--", "tests/evals/cases"),
            "Uncommitted benchmark")
    require(git(REPO, "rev-parse", "HEAD:tests/evals/cases") == design["shared_git_objects"]["tests/evals/cases"],
            "Use the pinned benchmark")
    rows = []
    for item in design["planned_order"]:
        arm = item["arm"]
        rows.append(dict(item, revision=design["revisions"][arm], launcher=design["launchers"][arm],
                         requested=requested(design["teams"][item["team"]], arm), observed=None))
    return dict(task=design["task"], rubric=design["rubric"], design=MATRIX_HASH,
                runs=rows, grader_image=IMAGE, protocol_hash=file_digest(PROTOCOL), **case_inputs())


def run(command, project, env):
    return subprocess.run(command, cwd=project, env=env, text=True, check=True,
                          stdout=subprocess.PIPE, timeout=90).stdout


def assignments(row):
    return {role: row["requested"]["plan-review" if role == "reviewer" else role]
            for role in ("coordinator", "planner", "implementer", "reviewer")}


def stage_runtime(row, directory, build):
    runtime = directory / "runtime"
    paths = ["config", "skills", "rules", "documentation/delivery.md", "documentation/ai-runner.md"]
    if row["arm"] == "before":
        paths.append("ai-runner")
    else:
        paths.extend(["bin/ai-runner", "ai-runner/package.json", "ai-runner/package-lock.json",
                      "ai-runner/.nvmrc", "ai-runner/src"])
    archive = git(REPO, "archive", row["revision"], "--", *paths, raw=True)
    with tarfile.open(fileobj=io.BytesIO(archive)) as files:
        files.extractall(runtime, filter="data")
    models = runtime / "config/models.json"
    config = parse_answer(models.read_text())
    roles = config["skills"]["deliver-task"]["roles"]
    tiers = {value if isinstance(value, str) else value["model"]: name
             for name, value in config["providers"]["openai"].items()}
    for role, entry in assignments(row).items():
        roles[role] = {"tier": tiers[entry["model"]], "effort": entry["effort"]}
    models.write_text(json.dumps(config, indent=2) + "\n")
    revision = _commit(runtime, "Freeze the release inputs and isolated Shuttle team")
    if row["arm"] == "after":
        app = runtime / "ai-runner"
        require(git(build, "rev-parse", "HEAD") == row["revision"] and
                not git(build, "status", "--porcelain", "--", "ai-runner", "bin"), "Wrong build checkout")
        require(subprocess.check_output(["node", "-v"], text=True).strip() == "v" + (app / ".nvmrc").read_text().strip(),
                "Wrong Node patch")
        shutil.copytree(build / "ai-runner/dist", app / "dist")
        # Only the offline resolver uses shared locked packages. No participant runs here.
        (app / "node_modules").symlink_to(build / "ai-runner/node_modules")
    catalog = directory / "codex-home/skills"
    catalog.mkdir(parents=True)
    for skill in (runtime / "skills").glob("*/SKILL.md"):
        (catalog / skill.parent.name).symlink_to(skill.parent)
    return dict(runtime_revision=revision, configuration=file_digest(models),
                launcher_hash=file_digest(runtime / row["launcher"]))


def register(cell, row, env, command):
    """Register a fresh planning checkpoint only. Never invoke a participant."""
    project = cell / "project"
    if row["arm"] == "before":
        env["DOCKER_HOST"] = os.environ["DOCKER_HOST"]
        require(env["DOCKER_HOST"].startswith("unix:///"), "Use a local Docker socket")
        image = run(["docker", "image", "inspect", "--format", "{{.Id}}", "python:3.12-slim"], project, env)
        require(image.strip() == IMAGE, "Wrong legacy image")
        volumes = run(["docker", "volume", "ls", "-q", "--filter", "name=" + row["store"]], project, env)
        require(not volumes.strip(), "Legacy volume already exists")
        args = [(cell / "brief.md").read_text()]
    else:
        args = ["--repo", project, "--authorize"]
    run([*command, "start", row["run"], *args], project, env)
    status = run([*command, "--json", "status", row["run"]], project, env)
    (cell / "status.json").write_text(status)


def prepare(directory, build, register_stores=False):
    plan = preview()
    require(not directory.is_relative_to(REPO), "Choose a fresh private directory outside the checkout")
    directory.mkdir(mode=0o700)
    for row in plan["runs"]:
        run_id = "shuttle-" + uuid.uuid4().hex[:16]
        cell = directory / str(row["position"])
        cell.mkdir(mode=0o700)
        for name in ("home", "worktrees", "tmp"):
            (cell / name).mkdir(mode=0o700)
        copy_fixture(CASE_DIR, cell, ("brief.md",), overlay=True)
        copy_fixture(SUITE, cell, (PROTOCOL.name,), overlay=True)
        project = copy_fixture(PROJECT_DIR / "project", cell / "project", BASE_FILES)
        base = _commit(project, "Start Shuttle booking exercise")
        require(sorted(git(project, "ls-files").splitlines()) == sorted(BASE_FILES), "Wrong inventory")
        require(plan.setdefault("base", base) == base == BASE, "Different project baseline")
        require(file_digest(cell / "brief.md") == plan["brief_hash"], "Different brief")
        row.update(stage_runtime(row, cell, build))
        env = dict(PATH=os.environ["PATH"], HOME=str(cell / "home"), CODEX_HOME=str(cell / "codex-home"),
                   TMPDIR=str(cell / "tmp"), AI_RUNNER_WORKTREES=str(cell / "worktrees"))
        launcher = cell / "runtime" / row["launcher"]
        if row["arm"] == "before":
            env["AI_DELIVERY_VOLUME"] = "eval-" + run_id
            store = env["AI_DELIVERY_VOLUME"]
            args = []
        else:
            store = str(cell / "store")
            args = ["--home", store]
        result = parse_answer(run([launcher, *args, "--json", "models", "deliver-task", "--provider", "openai"],
                                  project, env))
        resolved = {r["role"]: dict(model=r["model"], effort=r["effort"]) for r in result["roles"]}
        require(resolved == assignments(row), "Assignment mismatch")
        row.update(resolved=resolved, run=run_id, store=store)
        manifest = cell / "manifest.json"
        manifest.write_text(json.dumps(dict(plan, runs=[row]), indent=2) + "\n")
        manifest.chmod(0o400)
        row["manifest_hash"] = file_digest(manifest)
        if register_stores:
            register(cell, row, env, [launcher, *args])
    return plan


def history(snapshot_path=None):
    data = (snapshot_path.read_text() if snapshot_path else
            git(REPO, "show", HISTORICAL_REPORT))
    snapshot, _, groups = decode(data)
    observations = []
    for item in snapshot.rows:
        row = item.observation
        detail = thaw_metrics(row.details)
        usage = detail.get("usage", {})
        inputs = usage.get("input_tokens")
        if inputs is None and "uncached_input" in usage and "cached_input" in usage:
            inputs = usage["uncached_input"] + usage["cached_input"]
        observations.append(dict(id=row.uid, kind=row.kind, revision=row.revision, task=row.task,
                                 condition=row.condition, variant=row.variant, team=row.team,
                                 observed_model=detail.get("observed_model"), observed_effort=detail.get("observed_effort"),
                                 status=row.status, score=row.score,
                                 critical=row.critical, accepted=row.accepted, usd=row.usd, basis=row.basis,
                                 seconds=detail.get("participant_seconds"), tokens=detail.get("tokens"),
                                 input=inputs, cached=usage.get("cached_input_tokens", usage.get("cached_input")),
                                 output=usage.get("output_tokens", usage.get("output")),
                                 reasoning=usage.get("reasoning_tokens"),
                                 previous_usd_delta=item.previous_run.usd if item.previous_run else None,
                                 previous_score_delta=item.previous_run.score if item.previous_run else None))
    return dict(observations=observations, settings={k: v["metrics"] for k, v in groups.items()
                                                    if v["metrics"].get("scope") == "setting"})


def bound(cell, name, binding, digest):
    path = cell / name
    require(not path.is_symlink() and file_digest(path) == digest, "Changed evidence")
    record = parse_answer(path.read_text())
    require(record["binding"] == binding, "Evidence belongs to another run")
    return record


def replay_checks(project, head):
    checks = _trusted_checks(project, head, IMAGE)
    with tempfile.TemporaryDirectory() as work:
        snapshot = Path(work).resolve() / "snapshot"
        snapshot.mkdir()
        _export_delivery(project, head, snapshot)
        suites = delivery_checks.grade_suites(
            snapshot, IMAGE, snapshot.parent / "logs", {"public": 2, "submitted": 0},
            delivery_checks._run, delivery_checks.verdict,
        )
    return checks, {key: value["status"] for key, value in suites.items()}


def check_product(cell, ledger, binding, recheck):
    project = cell / "project"
    head = verify_commit(project, binding["head"])
    base = binding["base"]
    require(head != base and git(project, "merge-base", base, head) == base, "Not a submitted commit")
    audit = bound(cell, "audit.json", binding, ledger["audit_sha256"])
    require(audit["independent"] is True, "Missing independent audit")
    targets = {"approval": binding["plan"], "plan-review": binding["plan"],
               "final-review": git(project, "rev-parse", head + "^{tree}"), "ready": head}
    if ledger["state"] == "accepted":
        targets["acceptance"] = head
    for name, target in targets.items():
        receipt = bound(cell, name + ".json", binding, audit["receipts"][name])
        source = "runner" if name == "ready" else "independent" if name.endswith("review") else "human"
        require(receipt["kind"] == name and receipt["target"] == target and receipt["source"] == source
                and receipt["confirmed"] is True, "Invalid review, checkpoint or owner evidence")
    answers = {}
    for key, question in CASE["decisions"].items():
        decision = bound(cell, key + ".json", binding, audit["receipts"][key])
        require(decision["question"] == question and decision["source"] == "human"
                and decision["answer"].strip(), "Missing Shuttle decision")
        answers[key] = " ".join(decision["answer"].split())
    require(file_digest(cell / "assessment.json") == audit["assessment_sha256"], "Assessment changed")
    review = read_review(cell, binding["run"], head)
    judgments = {name: result["status"] for name, result in review.items()}
    checks, suites = replay_checks(project, head) if recheck else (None, {})
    passed = bool(checks and all(checks.values()) and suites == {"public": "pass", "submitted": "reported"} and
                  all(result == "pass" for name, result in judgments.items() if name not in PROCESS_CRITERIA))
    return dict(passed=passed if checks else None, checks=checks, judgments=judgments, suites=suites,
                passed_count=sum(checks.values()) if checks else None,
                critical_failures=[key for key, critical in CASE["criteria"].items()
                                   if critical and not checks[key]] if checks else None), answers


def reconcile(cell, row, plan, ledger, seen):
    manifest_path = cell / "manifest.json"
    binding = ledger["binding"]
    require(file_digest(manifest_path) == binding["manifest_sha256"], "Manifest changed")
    manifest = parse_answer(manifest_path.read_text())
    saved, = manifest["runs"]
    require(all(manifest[k] == v for k, v in plan.items() if k != "runs") and
            all(saved[k] == v for k, v in row.items()) and saved["resolved"] == assignments(row),
            "Wrong release, team or grading inputs")
    require(binding["base"] == manifest["base"] == BASE
            and binding["run"] == saved["run"], "Wrong run or starter")
    claim(binding["run"], seen["run"])
    export = bound(cell, "export.json", binding, ledger["export_sha256"])
    require(export["source"] in ("client-export", "provider-export"), "Unknown accounting source")
    sessions = export["sessions"]
    inventory = {entry["id"]: entry for entry in ledger["inventory"]}
    require(len(inventory) == len(ledger["inventory"]), "Repeated inventory entry")
    identities = {entry["id"] for entry in sessions}
    require(identities <= inventory.keys() and (not ledger["closed"] or identities == inventory.keys()),
            "Session inventory mismatch")
    for entry in inventory.values():
        claim(entry["id"], seen["session"])
        claim(entry["attempt"], seen["attempt"])
    for session in sessions:
        expected = inventory[session["id"]]
        require(all(session[k] == expected[k] for k in ("attempt", "role")), "Wrong role or attempt")
    for response in {r["id"] for session in sessions for r in session["responses"]}:
        claim(response, seen["response"])
    return sessions


def collect(directory, recheck=False):
    plan = preview()
    require(directory.is_dir(), "Missing private evidence directory")
    seen = {key: set() for key in ("run", "session", "attempt", "response")}
    results, answers = [], None
    for row in plan["runs"]:
        position = str(row["position"])
        cell = directory / position
        path = directory / (position + ".json")
        if not path.exists():
            results.append(summarize(row, {}, [], {}))
            continue
        ledger = parse_answer(path.read_text())
        sessions = reconcile(cell, row, plan, ledger, seen)
        quality = {}
        if ledger["state"] in ("ready", "accepted"):
            require(ledger["binding"]["plan"], "Missing plan reference")
            quality, decisions = check_product(cell, ledger, ledger["binding"], recheck)
            require(answers is None or answers == decisions, "Different Shuttle answers")
            answers = decisions
        results.append(summarize(dict(row, resolved=assignments(row)), ledger, sessions, quality))
    return dict(plan, runs=results, **pair_results(results))


def audit(directory):
    """Check separately captured, pre-participant status exports without touching either store."""
    report = collect(directory)
    seen_runs, stores = set(), set()
    for row in report["runs"]:
        require(row["state"] == "unmeasured", "Keep rehearsal and participant evidence separate")
        cell = directory / str(row["position"])
        manifest = parse_answer((cell / "manifest.json").read_text())
        saved, = manifest["runs"]
        require(all(manifest[key] == report[key] for key in ("design", "task", "rubric", "grader_image", "protocol_hash",
                                                             *case_inputs())), "Changed inputs")
        require(all(saved[key] == row[key] for key in ("position", "team", "arm", "launcher", "revision", "requested"))
                and saved["resolved"] == assignments(row), "Unexpected rehearsal settings")
        claim(saved["run"], seen_runs)
        claim(saved["store"], stores)
        project = cell / "project"
        runtime = cell / "runtime"
        base = git(project, "rev-parse", "HEAD")
        require(base == manifest["base"] == BASE
                and not git(project, "status", "--porcelain", "--ignored")
                and file_digest(cell / PROTOCOL.name) == report["protocol_hash"]
                and file_digest(cell / "brief.md") == report["brief_hash"], "Starter changed")
        require(git(runtime, "rev-parse", "HEAD") == saved["runtime_revision"]
                and not git(runtime, "status", "--porcelain", "--untracked-files=no")
                and file_digest(runtime / row["launcher"]) == saved["launcher_hash"]
                and file_digest(runtime / "config/models.json") == saved["configuration"], "Runtime changed")
        status = parse_answer((cell / "status.json").read_text())
        require(status["head"] == base, "Wrong registered base")
        if row["arm"] == "before":
            require(status["id"] == saved["run"] and status["state"] == "PLANNING"
                    and status["brief"] == (cell / "brief.md").read_text()
                    and status["config_revision"] == saved["runtime_revision"]
                    and saved["store"] == "eval-" + saved["run"]
                    and git(cell / "worktrees" / ("delivery-" + saved["run"]) / "project",
                            "rev-parse", "HEAD") == base, "Wrong legacy checkpoint")
            store_kind = "docker-volume"
        else:
            require(status["runId"] == saved["run"] and status["phase"] == "planning"
                    and status["sessionsStarted"] == 0 and status["planRef"] is None
                    and saved["store"] == str(cell / "store") and (cell / "store/runner.sqlite").is_file(),
                    "Wrong SQLite checkpoint")
            store_kind = "private-sqlite"
        row.update(resolved=assignments(row), store_kind=store_kind, base=base, checkpoint="planning",
                   configuration=saved["configuration"], launcher_hash=saved["launcher_hash"],
                   runtime_revision=saved["runtime_revision"])
    return dict(report, live_ready=False, observation="offline registration only",
                scenario_estimates=scenarios(), pricing="OpenAI Standard USD, 2026-12-27")


def scenarios():
    runs = preview()["runs"]
    snapshot, _, _ = decode(git(REPO, "show", HISTORICAL_REPORT))
    results = {}
    for item in snapshot.rows:
        row = item.observation
        if row.task == "implement-change/java" and row.variant in ("C-medium", "D-medium"):
            detail = thaw_metrics(row.details)
            reviewer, = [agent["usage"] for agent in detail["agents"] if agent["role"] == "reviewer"]
            results[row.variant] = scenario(runs, detail["usage"], reviewer)
            results[row.variant]["cold_cache"] = scenario(runs, detail["usage"], reviewer, cold=True)
    return results
