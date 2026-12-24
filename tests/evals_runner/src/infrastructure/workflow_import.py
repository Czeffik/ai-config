"""Import a selected ai-runner status and operator-supplied scoped evidence."""

from datetime import date, datetime
from decimal import Decimal, DecimalException
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import sqlite3
import subprocess
import tempfile

import infrastructure.delivery_checks as delivery_checks
from domain.measurements import Observation, Rejected, REVISION, Snapshot, update
from domain.metric_fields import freeze_metrics
import domain.workflow_score as score
from domain.trials import digest
from infrastructure.artifacts import file_digest
from infrastructure.workflow_prepare import BASE_FILES, CASE, PROJECT_DIR, case_inputs, git, preview_workflow, validate_runtime


def _unique_pairs(pairs):
    record = dict(pairs)
    if len(record) != len(pairs):
        raise ValueError("Repeated key in workflow JSON")
    return record


def _load(path, *, decimal=True):
    with Path(path).open(encoding="utf-8") as stream:
        return json.load(stream, parse_float=Decimal if decimal else float, object_pairs_hook=_unique_pairs)


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _revision(value):
    return isinstance(value, str) and REVISION.fullmatch(value) is not None


def _commit(project, value):
    _require(_revision(value) and git(project, "rev-parse", "--verify", value + "^{commit}") == value,
             "Expected the full ID of an observed commit")
    return value


def _validate_run(directory, manifest, status):
    project, runtime = directory / "project", directory / "runtime"
    preview = preview_workflow(manifest["variant"])
    row = preview["teams"][0]
    _require(manifest["version"] == 1 and all(manifest[key] == expected for key, expected in {
        "task": CASE["task"], "condition": CASE["condition"], "rubric": CASE["rubric"],
        "provider": preview["provider"], "client_kind": preview["client"],
        "order": row["order"], "team": row["team"], **case_inputs(),
    }.items()), "Prepared workflow differs from this case. Use the original measurement revision")
    validate_runtime(runtime, manifest)
    _require(file_digest(directory / "brief.md") == manifest["brief_hash"], "Prepared workflow brief changed")

    base = _commit(project, manifest["base"])
    starter_paths = git(project, "ls-tree", "-r", "--name-only", base).splitlines()
    _require(set(starter_paths) == set(BASE_FILES) and git(project, "rev-list", "--count", base) == "1",
             "Prepared base does not contain the fixed Shuttle starter")
    for name in BASE_FILES:
        expected = git(project, "hash-object", "--no-filters", str(PROJECT_DIR / "project" / name))
        _require(git(project, "rev-parse", f"{base}:{name}") == expected,
                 "Prepared base contains a changed Shuttle starter file")
    head = _commit(project, status["head"])
    git(project, "merge-base", "--is-ancestor", base, head)
    _require(status["id"] == manifest["run"] and status["base"] == base
             and status["config_revision"] == manifest["runtime_revision"]
             and status["brief"] == (directory / "brief.md").read_text(encoding="utf-8").strip(),
             "Status does not match the prepared run, base, runtime, or brief")
    _replay_status(project, runtime, manifest, status)
    return git(project, "rev-parse", head + "^{tree}")


def _replay_status(project, runtime, manifest, status):
    runner = runpy.run_path(str(runtime / "skills/deliver-task/state.py"))
    version = status.get("workflow_version")
    _require(version is None or type(version) is int and version == 1, "Unsupported workflow version")
    saved_plan = version == 1
    _require(saved_plan or ("plan_snapshots" not in status
                            and not any(event["action"] == "save-plan" for event in status["events"])),
             "Saved plans require workflow version 1")
    snapshots = status.get("plan_snapshots", [])
    _require(isinstance(snapshots, list), "Invalid private plan snapshots")
    snapshot_by_ref = {}
    for snapshot in snapshots:
        ref = snapshot["ref"]
        _require(ref not in snapshot_by_ref, "Duplicate private plan snapshot")
        snapshot_by_ref[ref] = snapshot
    used_snapshots = set()
    plan = f'documentation/tasks/{status["id"]}/plan.md'
    checkpoint = None
    modern = False
    db = sqlite3.connect(":memory:") if saved_plan else None
    if db is not None:
        db.execute("CREATE TABLE runs (id TEXT PRIMARY KEY, payload TEXT NOT NULL)")
        db.execute("CREATE TABLE events (id TEXT, payload TEXT NOT NULL)")
        db.execute("CREATE TABLE plan_snapshots (id TEXT, revision INTEGER, head TEXT, ref TEXT, content TEXT)")
        db.commit()
    transactional_actions = {"claim", "register-claim", "release-claim", "suspend-blocked-claim", "block", "unblock",
                             "report-question", "resolve-question", "retry-question"}
    prior_utc = None
    for index, event in enumerate(status["events"]):
        utc = datetime.fromisoformat(event["utc"])
        _require(utc.tzinfo is not None and (prior_utc is None or utc >= prior_utc),
                 "Status history has invalid event chronology")
        prior_utc = utc
        head = _commit(project, event["head"])
        head_tree = git(project, "rev-parse", head + "^{tree}")
        # A saved plan is accepted only with a clean index; its event records HEAD
        # but not the index tree. The preceding event can have a staged tree.
        tree = head_tree if event["action"] in {"save-plan", *transactional_actions} else event["tree"]
        _require(_revision(tree) and git(project, "cat-file", "-t", tree) == "tree",
                 "Status event requires an observed Git tree")
        if event["action"] == "init":
            _require(head == manifest["base"], "Registration does not match the prepared base")
        plan_blob = "-"
        plan_entry = git(project, "ls-tree", tree, "--", plan)
        if plan_entry.startswith("100644 blob "):
            plan_blob = plan_entry.split()[2]
        paths = git(project, "diff-tree", "-r", "--no-renames", "--name-only", head_tree, tree)
        context = dict(id=status["id"], root=status["root"], head=head,
                       parents=git(project, "show", "-s", "--format=%P", head),
                       head_tree=head_tree, staged_tree=tree, plan_blob=plan_blob,
                       path_ok="yes" if paths == plan else "no", config_revision=manifest["runtime_revision"])
        try:
            if event["action"] == "worker" and not modern:
                name, path = event["args"]
                active = any(claim["name"] == name and claim["path"] == path
                             for claim in status.get("claims", []))
                following = next((item for item in status["events"][index + 1:]
                                  if item["action"] in {"check", "record", "replan", "worker", "release-claim"}), None)
                if (active or following is not None and (
                    following["action"] == "check" and "worker_snapshot" in following
                    or following["action"] == "release-claim" and following["args"][0] == name
                )):
                    modern = True
            if "worker_snapshot" in event:
                modern = True
            if saved_plan:
                snapshot = None
                if event["action"] == "save-plan":
                    record = snapshot_by_ref.get(event["ref"])
                    _require(record is not None and record["revision"] == event["revision"]
                             and record["head"] == head, "Private plan snapshot missing or mismatched")
                    snapshot = record["plan"]
                    used_snapshots.add(event["ref"])
                    if len(snapshot["tasks"]) > 1:
                        modern = True
                if modern:
                    worker = event.get("worker_snapshot")
                    if worker:
                        worker_head = _commit(project, worker["head"])
                        _require(git(project, "rev-parse", worker_head + "^{tree}") == worker["base_tree"]
                                 and _revision(worker["tree"])
                                 and git(project, "cat-file", "-t", worker["tree"]) == "tree",
                                 "Invalid worker snapshot")
                        context.update(worker_head=worker_head, worker_tree=worker["tree"],
                                       worker_base=worker["base_tree"])
                        if event["action"] == "check":
                            if worker_head == head:
                                context["merged_tree"] = worker["tree"]
                            else:
                                env = os.environ | {"GIT_AUTHOR_NAME": "delivery", "GIT_AUTHOR_EMAIL": "delivery@invalid",
                                                    "GIT_COMMITTER_NAME": "delivery", "GIT_COMMITTER_EMAIL": "delivery@invalid"}
                                snapshot_commit = subprocess.run(
                                    ["git", "commit-tree", worker["tree"], "-p", worker_head], cwd=project,
                                    input="Delivery worker snapshot\n", text=True, capture_output=True,
                                    env=env, check=True).stdout.strip()
                                context["merged_tree"] = git(project, "merge-tree", "--write-tree",
                                                             "--merge-base=" + worker_head, head, snapshot_commit)
                    elif event["action"] == "register-claim":
                        matches = [claim for claim in checkpoint.get("claims", [])
                                   if claim["name"] == event["args"][0]]
                        _require(len(matches) == 1, "Missing registered claim")
                        context["worker_head"] = matches[0]["head"]
                    runner["execute"](db, event["action"], event.get("args", []), context,
                                      json.dumps(snapshot) if snapshot is not None else None)
                    db.commit()
                    checkpoint = runner["saved_run"](db, status["id"])
                    generated = runner["history"](db, status["id"])[-1]
                    # Earlier modern runners did not persist the plan reference on
                    # handoff events. Execute already validates the active plan,
                    # complete receipts and HEAD; retain its binding for replay.
                    if event["action"] in {"verify", "ready", "accept"} and "ref" not in event:
                        generated = {k: v for k, v in generated.items() if k != "ref"}
                    _require({k: v for k, v in generated.items() if k != "utc"}
                             == {k: v for k, v in event.items() if k != "utc"},
                             "Status history has mismatched event evidence")
                elif event["action"] in transactional_actions:
                    runner["execute"](db, event["action"], event["args"], context)
                    db.commit()
                    checkpoint = runner["saved_run"](db, status["id"])
                    generated = runner["history"](db, status["id"])[-1]
                    _require({k: v for k, v in generated.items() if k != "utc"}
                             == {k: v for k, v in event.items() if k != "utc"},
                             "Status history has mismatched claim evidence")
                else:
                    previous = checkpoint
                    if event["action"] == "approve":
                        context["snapshot_plan"] = snapshot_by_ref[checkpoint["active_plan_ref"]]["plan"]
                    checkpoint = runner["replay_saved_plan_event"](checkpoint, event, context, snapshot)
                    if event["action"] == "record" and previous.get("claims"):
                        plan_record = snapshot_by_ref[previous["active_plan_ref"]]
                        if len(plan_record["plan"]["tasks"]) == 1:
                            checkpoint["claims"] = []
                    db.execute("INSERT OR REPLACE INTO runs VALUES (?, ?)",
                               (status["id"], json.dumps(checkpoint)))
                    db.execute("INSERT INTO events VALUES (?, ?)", (status["id"], json.dumps(event)))
                    if snapshot is not None:
                        db.execute("INSERT INTO plan_snapshots VALUES (?, ?, ?, ?, ?)",
                                   (status["id"], event["revision"], head, event["ref"], json.dumps(snapshot)))
                    db.commit()
            else:
                checkpoint = runner["transition"](checkpoint, event["action"], event["args"], context)
        except runner["Rejected"] as error:
            raise ValueError("Invalid ai-runner status transition") from error
        if event["action"] not in {"save-plan", *transactional_actions}:
            _require(checkpoint["state"] == event["state"], "Status history has a mismatched checkpoint state")
    _require(used_snapshots == set(snapshot_by_ref), "Unused private plan snapshot")
    _require(checkpoint is not None and checkpoint == {key: value for key, value in status.items()
                                                        if key not in {"events", "plan_snapshots", "next"}},
             "Status history does not match the selected checkpoint")


def event_reference(run, index, event):
    """Derive a stable reference for a supplied independent receipt for a status event."""
    return digest([run, index, event])


def _workflow_events(status, final_tree, state):
    gates, decisions = [], {}
    point_by_question = {question: point for point, question in CASE["decisions"].items()}
    point = None
    for index, event in enumerate(status["events"]):
        action, args = event["action"], event.get("args", [])
        ref = event_reference(status["id"], index, event)
        if action == "ask":
            point = point_by_question.get(args[0])
        elif action == "decide":
            if point:
                decisions[point] = score.Decision(point, digest(" ".join(args[0].split())), ref)
            point = None
        elif action == "plan-review":
            gates = [score.Gate("plan-review", args[0], ref)]
        elif action == "approve":
            gates.append(score.Gate("approval", args[0], ref))
        elif action == "replan":
            gates = []
        elif action == "fix":
            gates = [gate for gate in gates if gate.kind != "final-review"]
        elif action == "review" and args[-3] == final_tree and state == "complete":
            gates.append(score.Gate("final-review", args[-3], ref))
        elif action == "accept":
            gates.append(score.Gate("acceptance", args[0], ref))
    return tuple(gates), tuple(decisions.values())


def _decimal(value):
    if value is None:
        return None
    _require(type(value) in (str, int, Decimal), "Invalid usage quantity")
    return Decimal(value)


def _usage(record, binding):
    parts = []
    for part in record["segments"]:
        terms = part.get("basis")
        observed = part.get("observed")
        parts.append(score.SegmentUsage(
            segment=part["segment"], complete=part["complete"], actor=part.get("actor"),
            observed=score.Assignment(**observed) if observed is not None else None,
            phase=part.get("phase"), skill=part.get("skill"),
            participant_seconds=_decimal(part.get("participant_seconds")),
            tokens=tuple(sorted(part.get("tokens", {}).items())), usd=_decimal(part.get("usd")),
            basis=score.PriceBasis(terms["id"], date.fromisoformat(terms["date"]), terms["kind"]) if terms else None,
        ))
    return score.Usage(binding, record["id"], tuple(parts), _decimal(record.get("elapsed_seconds")))


def _source(record, binding):
    _require(score.Binding(**record["binding"]) == binding, "Evidence does not match the selected run")
    return record


def _independent_artifact(directory, reference, binding, references):
    name, expected = reference["file"], reference["sha256"]
    _require(isinstance(name, str) and Path(name).name == name and name.endswith(".json")
             and isinstance(expected, str) and score.DIGEST.fullmatch(expected) and expected not in references,
             "Every assessment and receipt requires a separate JSON artifact and digest")
    path = directory / name
    _require(path.is_file() and not path.is_symlink(), "Separate evidence artifact is missing or changed")
    artifact = path.read_bytes()
    _require(hashlib.sha256(artifact).hexdigest() == expected, "Separate evidence artifact is missing or changed")
    references.add(expected)
    record = json.loads(artifact, parse_float=Decimal, object_pairs_hook=_unique_pairs)
    return _source(record, binding)


def _export_delivery(project, head, directory):
    directory.chmod(0o755)
    entries = git(project, "ls-tree", "-rz", head, raw=True).split(b"\0")
    for entry in filter(None, entries):
        metadata, name = entry.decode().split("\t", 1)
        mode, kind, oid = metadata.split()
        path = Path(name)
        _require(kind == "blob" and mode in {"100644", "100755"} and not path.is_absolute()
                 and not {".git", ".."}.intersection(path.parts),
                 "Grading requires ordinary source files in the delivered commit")
        path = directory / path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(git(project, "cat-file", "blob", oid, raw=True))


def _trusted_checks(project, head, image):
    _require(isinstance(image, str) and delivery_checks.IMAGE_ID.fullmatch(image),
             "Assessment requires an exact local grader image ID")
    with tempfile.TemporaryDirectory() as temporary, tempfile.TemporaryDirectory() as config:
        snapshot = Path(temporary).resolve()
        _export_delivery(project, head, snapshot)
        try:
            docker = delivery_checks._local_docker(config)
            resolved = delivery_checks.resolve_image(image, docker)
            code, output = delivery_checks._run(docker, snapshot, resolved, "hidden")
        except (OSError, ValueError, subprocess.SubprocessError):
            return None
    status, passed, total = delivery_checks.verdict("hidden", code, output)
    if status not in {"pass", "fail"}:
        return None
    matches = re.findall(r"^test_([a-z0-9_]+) \(probe\.BookingAcceptance\.test_\1\) \.\.\. (ok|FAIL|ERROR)$",
                         output, re.MULTILINE)
    checks = {name.replace("_", "-"): result == "ok" for name, result in matches}
    if set(checks) != set(CASE["criteria"]) or len(matches) != total or sum(checks.values()) != passed:
        return None
    return checks


def _assessment(record, binding, project, manifest):
    _require(record["independent"] is True and record["grader_hash"] == manifest["grader_hash"],
             "Assessment must use the independent prepared Shuttle rubric")
    supplied = record["checks"]
    _require(set(supplied) == set(CASE["criteria"]) and all(type(value) is bool for value in supplied.values()),
             "Assessment must declare every fixed criterion")
    checked = _trusted_checks(project, binding.head, record["image"])
    if checked is None:
        return None
    _require(checked == supplied, "Independent assessment disagrees with trusted Shuttle check replay")
    return score.Assessment(binding, record["id"], True, tuple(sorted(checked.items())))


def _read_workflow(directory, evidence_directory, manifest, status, evidence):
    final_tree = _validate_run(directory, manifest, status)
    binding = score.Binding(manifest["run"], manifest["task"], manifest["base"], status["head"],
                            manifest["configuration"], evidence["binding"]["client"], manifest["rubric"])
    _source(evidence, binding)
    _require(binding.client.startswith(manifest["client_kind"] + "-"), "Evidence uses a different client")
    state = evidence["state"]
    ready = status["state"] in {"READY_FOR_HUMAN_REVIEW", "ACCEPTED"}
    _require((state == "complete") == ready, "Evidence state disagrees with the runner checkpoint")
    gates, decisions = _workflow_events(status, final_tree, state)
    receipts = []
    references = set()
    for entry in evidence.get("receipts", []):
        record = _independent_artifact(evidence_directory, entry, binding, references)
        keys = {"id", "kind", "target", "source", "confirmed", "point"}
        receipts.append(score.Receipt(binding, **{key: record[key] for key in keys if key in record}))
    assessment = evidence.get("assessment")
    if assessment is not None:
        assessment = _independent_artifact(evidence_directory, assessment, binding, references)
        assessment = _assessment(assessment, binding, directory / "project", manifest)
    usage = evidence.get("usage")
    return score.Workflow(
        binding, final_tree, state,
        tuple(score.Criterion(key, critical) for key, critical in CASE["criteria"].items()),
        tuple(score.Assignment(*member) for member in manifest["team"]),
        gates=gates, decision_points=tuple(CASE["decisions"]), decisions=decisions, receipts=tuple(receipts),
        assessment=assessment,
        segments=tuple(score.Segment(**segment) for segment in evidence["segments"]),
        usage=_usage(_source(usage, binding), binding) if usage is not None else None,
    )


def _segments(verdict):
    parts = {item.segment: item for item in verdict.usage.segments} if verdict.usage else {}
    agents = {}
    requested = {member.role: member for member in verdict.team}
    records = []
    for segment in verdict.segments:
        metrics = {"id": digest(segment.id), "attempt_id": digest(segment.attempt)}
        if segment.state == "error":
            metrics["failures"] = 1
        part = parts.get(segment.id)
        metrics["usage_observed"] = part is not None
        if part is None:
            records.append(metrics)
            continue
        metrics.update(complete=part.complete, participant_seconds=part.participant_seconds,
                       usage=dict(part.tokens), usd=part.usd, phase=part.phase, skill=part.skill)
        if part.basis:
            metrics.update(price_basis=part.basis.id, price_kind=part.basis.kind, price_date=part.basis.date.isoformat())
        if part.actor is not None:
            metrics["agent_id"] = digest([verdict.binding.run, part.actor])
            actor = agents.setdefault(metrics["agent_id"], {"agent_id": metrics["agent_id"], "segments": []})
            actor["segments"].append(metrics)
            if part.observed is not None:
                observed = part.observed
                metrics.update(role=observed.role, observed_model=observed.model, observed_effort=observed.effort)
                expected = requested.get(observed.role)
                if expected:
                    metrics.update(requested_model=expected.model, requested_effort=expected.effort)
        records.append(metrics)
    for actor in agents.values():
        for field in ("role", "observed_model", "observed_effort", "requested_model", "requested_effort"):
            values = {part.get(field) for part in actor["segments"]}
            if len(values) == 1:
                actor[field] = values.pop()
    return records, list(agents.values())


def _checkpoints(status):
    running = hashlib.sha256()
    ancestors = []
    correction = False
    for event in reversed(status["events"]):
        if event["action"] in {"fix", "replan"}:
            correction = True
        ancestors.append(correction and event.get("state") == "READY_FOR_HUMAN_REVIEW")
    records = []
    for event, corrected in zip(status["events"], reversed(ancestors)):
        running.update(bytes.fromhex(digest(event)))
        records.append({"id": running.hexdigest(), "revision": event["head"], "correction": corrected})
    records[-1]["correction"] = False
    return records[-1], records[:-1]


def _observation(verdict, manifest, status):
    totals = verdict.totals
    checkpoint, ancestors = _checkpoints(status)
    binding = verdict.binding
    segments, agents = _segments(verdict)
    decisions_hash = digest(verdict.decisions) if verdict.decisions is not None else None
    basis = f"{totals.basis.kind}:{totals.basis.id}" if totals.basis else None
    match = digest([binding.task, manifest["condition"], binding.rubric, manifest["base"],
                    manifest["case_hash"], manifest["brief_hash"], manifest["grader_hash"], decisions_hash])
    details = freeze_metrics({
        "base_revision": binding.base, "configuration_hash": binding.configuration, "rubric": binding.rubric,
        "input_hash": manifest["case_hash"], "grader_hash": manifest["grader_hash"], "starter_hash": manifest["starter_hash"],
        "delivered_revision": binding.head if status["state"] in {"READY_FOR_HUMAN_REVIEW", "ACCEPTED"} else None,
        "checkpoint": checkpoint, "checkpoint_ancestors": ancestors,
        "assessment_hash": digest(verdict.assessment_id) if verdict.assessment_id else None,
        "decisions_hash": decisions_hash, "coverage": {"checked": verdict.checked, "passed": verdict.passed,
                                                       "total": len(verdict.checks), "critical": verdict.critical},
        "checks": [{"id": item.id, "critical": item.critical, "status": _check_status(result)}
                   for item, result in verdict.checks],
        "attempts": totals.attempts or None, "expected_segments": totals.expected, "segments": segments,
        "failures": sum(segment.state == "error" for segment in verdict.segments) if segments else None,
        "observed_segments": totals.observed, "finalized_segments": totals.complete, "priced_segments": totals.priced,
        "agents": agents, "elapsed_seconds": totals.elapsed_seconds, "participant_seconds": totals.participant_seconds,
        "usage": dict(totals.tokens), "usd": totals.usd,
    })
    observation = Observation(
        uid=digest([binding.run, binding.task, binding.base, binding.configuration]),
        at=status["events"][0]["utc"], kind="workflow", task=binding.task, condition=manifest["condition"],
        revision=manifest["revision"], match=match, variant=manifest["variant"], order=manifest["order"],
        team=tuple((member.role, member.model, member.effort) for member in verdict.team),
        client=binding.client, provider=manifest["provider"], status=verdict.status, usd=totals.usd,
        basis=basis, score=verdict.score, accepted=verdict.accepted, critical=verdict.critical,
        verified=verdict.verified, details=details,
    )
    checked = update(Snapshot(), (observation,))
    if isinstance(checked, Rejected):
        return checked
    return checked.rows[0].observation if checked.rows else checked.partials[0]


def _check_status(value):
    return {True: "pass", False: "fail", None: "unverified"}[value]


def import_workflow(manifest_path, status_path, evidence_path):
    """Read three private JSON files and return one publishable observation or rejection."""
    try:
        manifest = _load(manifest_path)
        status = _load(status_path, decimal=False)
        evidence = _load(evidence_path)
        workflow = _read_workflow(Path(manifest_path).resolve().parent, Path(evidence_path).resolve().parent,
                                  manifest, status, evidence)
        verdict = score.grade(workflow)
        if isinstance(verdict, score.Rejected):
            return Rejected(verdict.message)
        return _observation(verdict, manifest, status)
    except json.JSONDecodeError:
        return Rejected("Invalid workflow JSON")
    except ValueError as error:
        return Rejected(str(error))
    except (OSError, KeyError, TypeError, IndexError, AttributeError, DecimalException, subprocess.SubprocessError):
        return Rejected("Cannot read the prepared workflow, status or scoped evidence")
