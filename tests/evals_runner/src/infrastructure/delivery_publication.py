"""Translate verified team and diagnostic receipts to publishable measurements."""

from pathlib import Path
import re

from infrastructure.artifacts import file_digest, fixture_sha256
from infrastructure.clients import claude_team_cost, trace_events
from infrastructure.delivery_report import read_batch
from domain.delivery_review import rubric
from domain.delivery_publication import (
    _actor, _delivery_checks, _price, _role, accounting_metrics, client_version, delivery_comparison, delivery_match, evidence_digest,
    with_matching_price_card,
)
from domain.parsing import parse_answer
from infrastructure.grading import saved_observations, validate_run_metadata
from domain.measurements import Observation, Rejected, Snapshot, update
from domain.metric_fields import TOKEN_CATEGORIES, freeze_metrics
from infrastructure.research_roles import child_assignments
from infrastructure.snapshots import (
    accounting_receipt_digest, claude_trace_accounting, claude_trace_result, recorded_accounting, trial_details,
)
from domain.workflow_checks import reviewer, role_name


USAGE_FIELDS = frozenset(TOKEN_CATEGORIES.split())


def _reported_model_costs(models):
    records = []
    for model, detail in sorted(models.items()):
        amount = claude_team_cost(detail.get("costUSD"), {model: detail})
        if amount is not None:
            records.append({"model": model, "usd": amount, "price_kind": "reported",
                            "price_basis": detail["costBasis"]})
    return records



def _interrupted_usage(root, receipt):
    # Only evidence recorded in the durable receipt can support interrupted usage.
    files = receipt.get("usage_hashes") or {}
    if set(files) - {"usage.json", "partial-usage.json"} or len(files) > 1:
        raise ValueError("Unexpected partial usage receipt")
    if not files:
        return {key: receipt.get(key) for key in ("seconds", "tokens")}
    name, expected = next(iter(files.items()))
    path = root / "runs" / receipt["candidate"] / name
    if path.is_symlink() or file_digest(path) != expected:
        raise ValueError("Interrupted usage changed since the attempt")
    usage = parse_answer(path.read_text())
    if receipt.get("seconds") is not None:
        usage["seconds"] = receipt["seconds"]
    return usage


def _delivery_observation(root, batch, prices, receipt, variant, effort, result):
    uid = receipt["candidate"]
    if re.fullmatch(r"[0-9a-f]{32}", uid) is None:
        raise ValueError("Invalid candidate ID")
    project = batch["project"]
    mapped = batch["effort_map"][effort]
    team = {role: (model, mapped) for role, model in batch["teams"][variant].items()}
    team_entries = (("coordinator", *team["coordinator"]),
                    *((role, *settings) for role, settings in sorted(team.items()) if role != "coordinator"))
    status = result["status"] if result is not None else "interrupted"
    usage = result if result is not None else _interrupted_usage(root, receipt)
    usage = with_matching_price_card(usage, prices)
    metrics, cost, basis = accounting_metrics(usage, uid, team)
    rubric_hash = evidence_digest(rubric(project))
    if batch["rubric_sha256"] != rubric_hash:
        raise ValueError("Delivery assessment rubric changed since the run")
    starter, protocol, treatment = delivery_comparison(batch, variant)
    metrics.update(candidate_id=uid, provenance="delivery-receipt", rubric=f"{project}-delivery",
                   version=f"v{batch['version']}", starter_hash=starter, input_hash=protocol,
                   grader_hash=batch["acceptance"], image_hash=evidence_digest(batch["image"]),
                   architecture_hash=batch.get("archunit", {}).get("checks"))
    if result is not None:
        checks, coverage = _delivery_checks(result, project)
        metrics.update(checks=checks, coverage=coverage, result_hash=receipt["sha256"],
                       base_revision=result["base"], delivered_revision=result["revision"],
                       clean=result["clean"], inputs_intact=result["inputs_intact"],
                       commits=result["commits"], omitted=result["omitted"], loaded=result["skill_loaded"],
                       routing=result["routing"])
    verified = status in {"pass", "fail"}
    return Observation(
        uid=uid, at=batch["utc"], kind="delivery", task=f"implement-change/{project}", condition="release",
        revision=batch["revision"], match=delivery_match(batch, project, starter, mapped, treatment, protocol, rubric_hash),
        variant=f"{variant}-{effort}", order=4 * ("low", "medium", "high").index(effort) + "ABCD".index(variant),
        team=team_entries, client=client_version(batch.get("client"), "codex"), provider="openai",
        status=status, usd=cost, basis=basis, score=None, accepted=(status == "pass") if verified else None,
        critical=None, verified=verified, details=freeze_metrics(metrics),
    )


def _validated(observations):
    if not observations:
        raise ValueError("No recorded observations to publish")
    snapshot = update(Snapshot(), observations)
    if isinstance(snapshot, Rejected):
        raise ValueError(snapshot.message)
    return tuple(observations)


def delivery_observations(root, *, allow_invalid=False):
    """Read the recorded batch without rerunning the participant or its graders."""
    root = Path(root)
    batch, grid, results, _ = read_batch(root)
    prices = parse_answer((root / "rates.json").read_text())["openai"]
    by_candidate = {result["candidate"]: result for result in results}
    observations = []
    for receipt, (variant, effort) in zip(batch["runs"], grid):
        if receipt.get("state") == "invalid":
            if allow_invalid:
                continue
            raise ValueError("The measured checkout changed during delivery")
        observations.append(
            _delivery_observation(root, batch, prices, receipt, variant, effort, by_candidate.get(receipt["candidate"]))
        )
    return () if allow_invalid and not observations else _validated(observations)


def _observed_usage(value):
    return {key: count for key, count in (value or {}).items()
            if key in USAGE_FIELDS and type(count) is int and count >= 0}


def _codex_turns(trace, uid):
    turns = []
    for index, event in enumerate(trace_events(trace)):
        if event.get("type") == "turn.completed" and (usage := _observed_usage(event.get("usage"))):
            turns.append({"id": evidence_digest([uid, "codex-turn", index]), "usage": usage, "complete": True})
    return turns


def _diagnostic_actors(directory, meta, accounting, uid, team, price, turns):
    protocol = meta.get("grading", {})
    actors = []
    if "observations_sha256" in protocol and meta.get("exit_code") == 0:
        actors = saved_observations(directory, protocol).get("actors", [])
    root = next((actor for actor in actors if actor["role"] == "root"), {})
    launches = {role_name(event["spawn"].get("task_name")): event for event in root.get("events", [])
                if "spawn" in event}
    by_role = {row["role"]: row for row in accounting.get("roles", [])}
    for actor in actors:
        name = actor["role"]
        row = by_role.setdefault(name, {"role": name})
        for observed, field in (("actual_provider", "provider"), ("actual_model", "model"), ("effort", "effort")):
            if row.get(observed) is None:
                row[observed] = actor.get(field)
    if "root" not in by_role and (meta.get("effective_root_model") or turns):
        by_role["root"] = {"role": "root", "actual_model": meta.get("effective_root_model"),
                           "actual_provider": meta["provider"]}
    output = []
    for index, (name, row) in enumerate(sorted(by_role.items())):
        launch = launches.get(role_name(name))
        role = _role(name)
        if launch is not None and "researcher" in team:
            role = "source_reviewer" if reviewer(role_name(name), launch) else "researcher"
        actor = _actor(row, uid, team, price, index, role=role)
        if name == "root" and turns:
            actor["segments"] = turns
        output.append(actor)
    return output


def _diagnostic_observation(directory, rates_file):
    path = directory / "run.json"
    if path.is_symlink():
        raise ValueError("Unexpected link for a diagnostic receipt")
    meta = parse_answer(path.read_text())
    receipt = meta.get("publication")
    if not receipt or receipt.get("version") != 1:
        raise ValueError("Diagnostic publication requires a run with a recorded measured revision")
    validate_run_metadata(directory, meta)
    if receipt["state"] == "invalid":
        raise ValueError("Measured research inputs changed during execution")
    if receipt["state"] not in {"started", "interrupted", "complete"}:
        raise ValueError("Invalid diagnostic receipt state")
    if fixture_sha256(directory) != meta["fixture_sha256"]:
        raise ValueError("Diagnostic participant input changed since the run")
    if evidence_digest(meta["rubric"]) != receipt["rubric_sha256"]:
        raise ValueError("Diagnostic rubric changed since the run")
    for name in meta["sha256"]:
        if name == "prompt.txt":
            continue
        base = directory / "project"
        if not (base / name).resolve().is_relative_to(base):
            raise ValueError("Diagnostic evidence is outside the trial")
    team = tuple(tuple(entry) for entry in receipt["team"])
    if not team or team[0] != ("coordinator", meta["requested_model"], meta["client_effort"] or "default"):
        raise ValueError("Diagnostic coordinator settings changed since the run")
    requested = {role: (model, effort) for role, model, effort in team}
    config_path = directory / "project/config/models.json"
    if config_path.is_file():
        config = parse_answer(config_path.read_text())
        recorded = child_assignments(meta, config, meta["requested_model"])
        expected = {role: (member.model, member.effort or "default") for role, member in recorded.items()}
        if {role: value for role, value in requested.items() if role != "coordinator"} != expected:
            raise ValueError("Diagnostic child settings changed since the run")
    uid = receipt["id"]
    kind = meta["client_kind"]
    interrupted = receipt["state"] != "complete"
    checks, report = None, None
    trace = directory / "trace.jsonl"
    if not interrupted or "trace_sha256" in receipt:
        if trace.is_symlink() or (file_digest(trace) if trace.is_file() else None) != receipt.get("trace_sha256"):
            raise ValueError("Diagnostic trace changed since the run")
    if "accounting" in receipt:
        if (not receipt.get("trace_sha256")
                or receipt.get("accounting_sha256") != accounting_receipt_digest(receipt)):
            raise ValueError("Diagnostic accounting changed since the attempt")
        if kind == "claude" and receipt["accounting"] != claude_trace_accounting(trace):
            raise ValueError("Diagnostic accounting disagrees with the client trace")
    if not interrupted and meta["exit_code"] == 0:
        protocol = meta.get("grading")
        if not protocol or evidence_digest(protocol["answer_key"]) != receipt["answer_key_sha256"]:
            raise ValueError("Missing or changed diagnostic grading evidence")
        report = trial_details(directory, rates_file)
        checks = report["assessment"]["criteria"]
    status = "interrupted" if interrupted else "error" if meta["exit_code"] else report["summary"]["task_status"]
    accounting = recorded_accounting(directory, meta, rates_file)
    pricing = "reported" if kind == "claude" else "estimated"
    metrics, cost, basis = accounting_metrics(
        {**accounting, "roles": []}, uid, requested, pricing,
        _reported_model_costs,
    )
    if meta.get("seconds") is not None:
        metrics["seconds"] = meta["seconds"]
    metrics.update(provenance="diagnostic-receipt", version="v1", rubric=f"research-{meta['case']}",
                   input_hash=meta["fixture_sha256"], grader_hash=receipt["answer_key_sha256"])
    turns = []
    if receipt.get("trace_sha256"):
        if kind == "codex":
            turns = _codex_turns(trace, uid)
        elif usage := _observed_usage(claude_trace_result(trace).get("usage")):
            metrics["usage"] = usage
    if not interrupted or accounting.get("roles") or turns:
        actors = _diagnostic_actors(directory, meta, accounting, uid, requested, _price(accounting, pricing)[0], turns)
        if actors:
            metrics["agents"] = actors
    if checks is not None:
        metrics["checks"] = [{"id": name, "status": check["status"],
                              **({"critical": check["critical"]} if "critical" in check else {})}
                             for name, check in sorted(checks.items())]
        metrics["coverage"] = {"total": len(checks), "passed": sum(c["status"] == "pass" for c in checks.values()),
                               "checked": sum(c["status"] in {"pass", "fail"} for c in checks.values())}
    variant = f"{kind}-{meta['requested_model']}-{meta.get('requested_effort') or 'default'}"
    if len(variant) > 128:
        variant = f"{kind}-{evidence_digest(variant)}"
    return Observation(
        uid=uid, at=meta["started_at_utc"], kind="diagnostic", task=f"research-topic/{meta['case']}",
        condition=meta.get("recommendation") or "configured", revision=receipt["revision"],
        match=evidence_digest([kind, meta["case"], meta.get("recommendation"), meta["fixture_sha256"],
                               receipt["rubric_sha256"], receipt["answer_key_sha256"]]),
        variant=variant, order=int(evidence_digest([variant, team])[:12], 16), team=team,
        client=client_version(meta.get("client"), kind), provider=meta["provider"], status=status,
        usd=cost, basis=basis, score=None, accepted=None, critical=None,
        verified=status in {"pass", "fail"}, details=freeze_metrics(metrics),
    )


def diagnostic_observations(directories, rates_file=None):
    """Read measurable diagnostic receipts and their original grading protocol."""
    directories = [Path(directory).resolve(strict=True) for directory in directories]
    if len(directories) != len(set(directories)):
        raise ValueError("The same run directory was selected more than once")
    return _validated(tuple(_diagnostic_observation(directory, rates_file) for directory in directories))
