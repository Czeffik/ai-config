"""Compare implementation teams. Planning and collection never run a participant or Docker."""

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import signal
import shutil
import subprocess
import sys
import tempfile
from tempfile import TemporaryDirectory
import time
from uuid import uuid4

import infrastructure.java_delivery as java_delivery
from domain.delivery_report import DELIVERY_VERSION
from domain.pricing import STANDARD_PRICES
from infrastructure.artifacts import REPO, SHUTTLE_FILES, copy_fixture, file_digest, fixture_file
from infrastructure.delivery_checks import preflight, run_checks
from infrastructure.delivery_project import FIXTURE, SKILL, TEAM_TIERS, fixture_hash, freeze, prepare, prompt, tree_hash, write_json
from infrastructure.delivery_publication import delivery_observations, evidence_digest
from domain.delivery_review import rubric
from infrastructure.delivery_review import prepare_review
from infrastructure.delivery_team import interrupted_team, observe
from infrastructure.decision_inputs import measured_revision
from domain.parsing import parse_answer
from infrastructure.model_settings import configured_grid
from infrastructure.participant import isolated_home, login
from infrastructure.report_store import publish, validate_current
from infrastructure.runtime_inputs import copy_shared_inputs, copy_skill_inputs


TIMEOUT = 1800


def checkpoint(root, batch):
    temporary = root / ".delivery.json.tmp"
    write_json(temporary, batch)
    os.replace(temporary, root / "delivery.json")


def run_client(command, project, env, request, out, err, *, timeout=TIMEOUT, verify_stop=False):
    with subprocess.Popen(command, cwd=project, env=env, stdin=subprocess.PIPE, start_new_session=True,
                          text=True, stdout=out, stderr=err) as process:
        try:
            process.communicate(request, timeout=timeout)
        except BaseException:
            # Stop the owned session before the checkout or temporary login can be reused.
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait(timeout=10)
            raise
        finally:
            if verify_stop:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                else:
                    raise subprocess.SubprocessError("Client left a process group running")
        return process.returncode


def launch(directory, team, effort, client_effort, auth, rates):
    project = directory / "project"
    # --approve-for-me selects workspace-write. The CLI rejects combining it with --sandbox.
    command = ["codex", "exec", "--ignore-user-config", "--approve-for-me", "--json",
               "--model", team["coordinator"], "--cd", str(project), "-o", str(directory / "answer.txt"),
               "-c", 'model_provider="openai"', "-c", f"model_reasoning_effort={json.dumps(client_effort)}",
               "-c", "agents.enabled=" + ("true" if "implementer" in team else "false"),
               "-c", "skills.bundled.enabled=false", "-c", "features.memories=false",
               "-c", 'web_search="disabled"', "-c", "sandbox_workspace_write.network_access=false", "-"]
    write_json(directory / "run.json", {"provider": "openai", "team": team, "effort": effort})
    with isolated_home(auth) as env:
        start = time.monotonic()
        home = Path(env["CODEX_HOME"])
        try:
            with (directory / "trace.jsonl").open("w") as out, (directory / "stderr.log").open("w") as err:
                code = run_client(command, project, env, (directory / "prompt.txt").read_text(), out, err)
            seconds = round(time.monotonic() - start, 2)
            usage = observe(directory, home, team, client_effort, rates)
            write_json(directory / "usage.json", {"seconds": seconds, **usage})
        except BaseException:
            write_json(directory / "partial-usage.json", {
                "seconds": round(time.monotonic() - start, 2), "cost_usd": None,
                "roles": interrupted_team(directory, home),
            })
            raise
    return {"exit_code": code, "seconds": seconds, **usage}


class MeasuredRevisionChanged(ValueError):
    pass


def require_measured_revision(expected):
    try:
        actual = measured_revision()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        raise MeasuredRevisionChanged("The measured checkout changed during delivery") from error
    if actual != expected:
        raise MeasuredRevisionChanged("The measured checkout changed during delivery")


def attempt(root, batch, variant, effort, auth):
    candidate = uuid4().hex
    directory = root / "runs" / candidate
    packet = root / "reviews" / candidate
    receipt = {"candidate": candidate, "state": "started", "stage": "preparing",
               "seconds": None, "tokens": None, "cost_usd": None}
    batch["runs"].append(receipt)
    checkpoint(root, batch)
    try:
        require_measured_revision(batch["revision"])
        usage, checks = evaluate_candidate(root, batch, receipt, directory, packet, variant, effort, auth)
    except BaseException as error:
        # Keep the last durable checkpoint useful even when the first client never completes.
        invalid = isinstance(error, MeasuredRevisionChanged)
        if not invalid:
            try:
                require_measured_revision(batch["revision"])
            except MeasuredRevisionChanged:
                invalid = True
                print("Delivery evidence excluded because measured inputs changed", file=sys.stderr)
        receipt.update(state="invalid" if invalid else "interrupted", interruption=type(error).__name__,
                       evidence=[name for name in ("prompt.txt", "trace.jsonl", "run.json", "stderr.log",
                                                   "status.txt", "ignored.txt", "answer.txt", "partial-usage.json",
                                                   "usage.json")
                                 if (directory / name).is_file()])
        for name in ("usage.json", "partial-usage.json"):
            path = directory / name
            if path.is_file():
                receipt["usage_hashes"] = {name: file_digest(path)}
                break
        checkpoint(root, batch)
        raise
    receipt.update(state="complete", sha256=file_digest(directory / "result.json"))
    checkpoint(root, batch)
    if usage["exit_code"] or usage["routing"] != "pass" or any(c["status"] == "error" for c in checks.values()):
        raise ValueError(f"Client, routing or grader issue. Inspect {directory} before any further calls.")


def evaluate_candidate(root, batch, receipt, directory, packet, variant, effort, auth):
    candidate = receipt["candidate"]
    team = batch["teams"][variant]
    project = batch["project"]
    starter = java_delivery.STARTER if project == "java" else FIXTURE / "project"
    files = java_delivery.STARTER_FILES if project == "java" else SHUTTLE_FILES
    client_effort = batch["effort_map"][effort]
    inputs = prepare(directory, variant, team, effort, starter, starter_files=files,
                     client_effort=client_effort)
    if inputs["starter"] != batch["expected_starter"] or (
            inputs["starter"] != batch.setdefault("starter", inputs["starter"])):
        raise ValueError("The starter changed between attempts")
    fingerprint = file_digest(directory / "prompt.txt")
    receipt["stage"] = "delivery"
    checkpoint(root, batch)
    usage = launch(directory, team, effort, client_effort, auth, root / "rates.json")
    receipt.update(seconds=usage["seconds"], tokens=usage["tokens"], cost_usd=usage["cost_usd"], stage="grading",
                   usage_hashes={"usage.json": file_digest(directory / "usage.json")})
    checkpoint(root, batch)
    if file_digest(directory / "prompt.txt") != fingerprint:
        raise ValueError("The participant prompt changed")
    require_measured_revision(batch["revision"])
    delivery = freeze(directory, packet, inputs["base"])
    prepare_review(packet, candidate, delivery["revision"], project)
    grader = java_delivery.run_checks if project == "java" else run_checks
    checks = grader(packet / "source", batch["image"], directory)
    if project == "java":
        public = Path("src/test/java/PublicChecks.java")
        original = packet / "source" / public
        if not original.is_file() or file_digest(original) != file_digest(starter / public):
            delivery["inputs_intact"] = False
    result = {"project": project, "variant": variant, "effort": effort, "candidate": candidate,
              **inputs, **delivery, **usage,
              "checks": checks, "packet_hash": tree_hash(packet, exclude=("assessment.json",)),
              "input_protocol": batch["input_protocol"], "rubric_sha256": batch["rubric_sha256"]}
    evidence = ["prompt.txt", "trace.jsonl", "run.json", "status.txt", "ignored.txt"]
    if (directory / "answer.txt").is_file():
        evidence.append("answer.txt")
    else:
        result["gaps"].append("Missing final answer")
    evidence.extend(check["log"] for check in checks.values())
    result["hashes"] = {name: file_digest(directory / name) for name in evidence}
    require_measured_revision(batch["revision"])
    write_json(directory / "result.json", result)
    return usage, checks


def input_protocol():
    # Fingerprint the common instructions without the per-team assignment overlay.
    with TemporaryDirectory(prefix="delivery-inputs-") as work:
        root = Path(work)
        copy_shared_inputs(REPO, root)
        rules = tree_hash(root)
        copy_skill_inputs(REPO, root, SKILL)
        solo = prompt({}, "effort")
        team = prompt(dict.fromkeys(("coordinator", "implementer", "reviewer"), "model"), "effort")
        return {"A": evidence_digest(solo), "B": evidence_digest([solo, rules]),
                "team": evidence_digest([team, tree_hash(root)])}


def java_inputs():
    """Fingerprint the existing Wallet inventory independently of the execution workflow."""
    return {
        "acceptance": fixture_hash(java_delivery.FIXTURE / "probes", ("HiddenChecks.java",)),
        "expected_starter": fixture_hash(java_delivery.STARTER, java_delivery.STARTER_FILES),
        "archunit": {"checks": fixture_hash(java_delivery.STANDARDS, java_delivery.STANDARD_FILES),
                     "jars": java_delivery.JARS},
    }


def measure(teams, effort_map, prices, image, project, *, publish_results=False, pages=None):
    if publish_results:
        validate_current()
    revision = measured_revision()
    if project == "java":
        pinned = java_delivery.preflight(image)
        inputs = java_inputs()
    else:
        pinned = preflight(image)
        inputs = {"acceptance": file_digest(fixture_file(FIXTURE, "acceptance.py")),
                  "expected_starter": fixture_hash(FIXTURE / "project", SHUTTLE_FILES)}
    auth = login()
    client = subprocess.check_output(["codex", "--version"], text=True, timeout=15).strip()
    root = Path(tempfile.mkdtemp(prefix="delivery-")).resolve()
    print(f"Raw runs: {root}", flush=True)
    write_json(root / "rates.json", {"openai": prices})
    batch = {"version": DELIVERY_VERSION, "project": project, "utc": datetime.now(timezone.utc).isoformat(),
             "revision": revision, "image": pinned, "client": client, "teams": teams, "efforts": list(effort_map),
             "effort_map": effort_map,
             **inputs, "rubric_sha256": evidence_digest(rubric(project)),
             "input_protocol": input_protocol(),
             "prices": file_digest(root / "rates.json"), "runs": []}
    checkpoint(root, batch)
    try:
        for effort in effort_map:
            for variant in teams:
                print(f"{variant} · {effort}", flush=True)
                attempt(root, batch, variant, effort, auth)
    finally:
        if publish_results and batch["runs"]:
            observations = delivery_observations(root, allow_invalid=True)
            if observations:
                publish(observations, pages=pages)
    return root


def check_image(image):
    """Prove the local grader distinguishes trusted fixtures without starting Codex."""
    pinned = preflight(image)
    print(f"Local runtime {pinned}")
    with tempfile.TemporaryDirectory() as work:
        for label, expected in (("starter", 1), ("reference", 7)):
            path = Path(work).resolve() / label
            project = copy_fixture(FIXTURE / "project", path / "source", SHUTTLE_FILES)
            if label == "reference":
                shutil.copyfile(fixture_file(FIXTURE, "reference.py"), project / "shuttle.py")
            checks = run_checks(project, pinned, path)
            print(label, *(f"{name} {c['passed']}/{c['total']} {c['status']}" for name, c in checks.items()))
            wanted = {"public": ("pass", 2, 2), "hidden": ("pass" if expected == 7 else "fail", expected, 7),
                      "submitted": ("fail", 0, 0)}
            for name, result in checks.items():
                if (result["status"], result["passed"], result["total"]) != wanted[name]:
                    log = (path / result["log"]).read_text()
                    raise ValueError(f"Unexpected {label} {name} result. {log[-1500:]}")
    return 0


def read_price_card(path):
    return parse_answer(path.read_text()) if path else STANDARD_PRICES


def save_summary(root, report):
    (root / "summary.md").write_text(report)
