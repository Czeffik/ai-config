"""Refresh measurement snapshots from validated evidence without external effects."""

from dataclasses import dataclass, replace
from datetime import datetime
from decimal import Context, Decimal, DecimalException, localcontext
import re
from typing import Iterable

from domain.metric_fields import freeze_metrics, thaw_metrics


LABEL = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}")
DIGEST = re.compile(r"[0-9a-f]{64}")
REVISION = re.compile(r"(?:[0-9a-f]{40}|[0-9a-f]{64})")
UTC = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)")
KINDS = ("decision", "workflow", "delivery", "diagnostic")
GRADED = ("pass", "fail")
STATUSES = GRADED + ("unverified", "error", "interrupted")
ADDITIVE_USAGE = ("tokens", "seconds", "participant_seconds", "usd", "retries", "failures")
FINALIZED_USAGE = ("tokens", "seconds", "participant_seconds", "usd", "usage")
DECIMAL_SEGMENT_FIELDS = ("seconds", "elapsed_seconds", "participant_seconds", "usd")
PRICE_TERMS = ("price_basis", "price_kind", "price_date")
ACTOR_SCOPE = ("phase", "skill", "task")
Team = tuple[tuple[str, str, str], ...]


@dataclass(frozen=True, kw_only=True)
class Observation:
    uid: str
    at: str
    kind: str
    task: str
    condition: str
    revision: str
    match: str
    variant: str
    order: int
    team: Team
    client: str
    provider: str
    status: str
    usd: Decimal | None
    basis: str | None
    score: Decimal | None
    accepted: bool | None
    critical: int | None
    verified: bool
    details: tuple = ()


@dataclass(frozen=True)
class Delta:
    uid: str
    usd: Decimal | None
    score: Decimal | None


@dataclass(frozen=True)
class Row:
    observation: Observation
    previous_team: Delta | None = None
    previous_run: Delta | None = None


@dataclass(frozen=True)
class Snapshot:
    rows: tuple[Row, ...] = ()
    partials: tuple[Observation, ...] = ()


@dataclass(frozen=True)
class Rejected:
    message: str


def _matches(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def _nonnegative_integer(value):
    return type(value) is int and value >= 0


def _valid_decimal(value, maximum=None):
    if value is None:
        return True
    return (isinstance(value, Decimal) and value.is_finite() and value >= 0
            and (maximum is None or value <= maximum))


def _validate_segment_counts(record):
    segments = record.get("segments")
    observed = record.get("observed_segments")
    finalized = record.get("finalized_segments")
    priced = record.get("priced_segments")
    expected = record.get("expected_segments")
    if segments is not None:
        ids = [part["id"] for part in segments if part.get("id")]
        if len(set(ids)) != len(ids):
            raise ValueError("Repeated usage segment in measurement")
        with_usage = [part for part in segments if part.get("usage_observed") is not False]
        if (observed not in (None, len(with_usage))
                or finalized not in (None, sum(part.get("complete") is True for part in with_usage))
                or priced not in (None, sum(part.get("usd") is not None for part in with_usage))
                or expected is not None and len(segments) > expected):
            raise ValueError("Usage segment counts do not match the inventory")
        if any(any(part.get(key) is not None for key in ("complete", "usd", "usage", "participant_seconds",
                                                        "observed_model", "observed_effort"))
               for part in segments if part.get("usage_observed") is False):
            raise ValueError("A segment without usage evidence cannot contain usage figures")
        observed = len(with_usage)
    upper_bound = observed if observed is not None else expected
    if (expected is not None and observed is not None and observed > expected
            or upper_bound is not None and any(count is not None and count > upper_bound
                                               for count in (finalized, priced))):
        raise ValueError("Inconsistent usage segment counts")


def _complete_segment_inventory(record):
    segments = record.get("segments")
    return (segments is not None and record.get("expected_segments") == len(segments)
            and all(part.get("id") for part in segments))


def _segment_attempt_ids(record):
    return [part["attempt_id"] for part in record.get("segments") or [] if part.get("attempt_id")]


def _validate_attempts(record):
    attempts = record.get("attempts")
    if attempts is None:
        return
    attempt_ids = _segment_attempt_ids(record)
    known_attempts = len(set(attempt_ids))
    expected = record.get("expected_segments")
    has_segments = expected or record.get("observed_segments") or record.get("segments")
    # Each timeline segment without a known attempt ID can account for at most one more attempt.
    if (attempts < known_attempts or attempts == 0 and has_segments
            or expected is not None and attempts > known_attempts + expected - len(attempt_ids)):
        raise ValueError("Attempt count disagrees with usage segment evidence")


def _aggregate_values(record, usd=None):
    amounts = {(field, None): Decimal(record[field]) for field in ADDITIVE_USAGE if record.get(field) is not None}
    amounts.update({("usage", category): Decimal(value) for category, value in (record.get("usage") or {}).items()
                    if value is not None})
    if usd is not None:
        if amounts.get(("usd", None), usd) != usd:
            raise ValueError("Conflicting costs at the same scope")
        amounts["usd", None] = usd
    return amounts


def _validate_segment_totals(record, amounts, *, workflow):
    _validate_attempts(record)
    for (field, category), amount in amounts.items():
        total = _covered_total(record, field, category)
        if workflow and total is None:
            raise ValueError("Workflow aggregate requires complete usage coverage at its scope")
        subtotal = total if total is not None else _segment_total(record, field, category, partial=True)
        if ((total is not None and amount != total)
                or (subtotal is not None and amount < subtotal)):
            raise ValueError("Aggregate usage disagrees with the segment inventory")


def _shared_segment_facts_agree(left, right):
    for key in left.keys() & right.keys():
        a, b = left[key], right[key]
        if a is None or b is None:
            continue
        if key == "usage":
            if not _shared_segment_facts_agree(a, b):
                return False
        elif key in DECIMAL_SEGMENT_FIELDS:
            if Decimal(a) != Decimal(b):
                return False
        elif a != b:
            return False
    return True


def _merge_segment_views(left, right):
    if not _shared_segment_facts_agree(left, right):
        raise ValueError("Actor segment disagrees with the run inventory")
    merged = dict(left)
    for key, value in right.items():
        if merged.get(key) is None:
            merged[key] = value
        elif key == "usage" and value is not None:
            merged[key] = merged[key] | {k: v for k, v in value.items() if merged[key].get(k) is None}
    return merged


def _reconcile_segment_views(source):
    metrics = dict(source)
    agents = []
    run_inventory = metrics.get("segments")
    identified = [part for part in run_inventory or [] if part.get("id")]
    unidentified = [part for part in run_inventory or [] if not part.get("id")]
    by_id = {part["id"]: part for part in identified}
    if len(by_id) != len(identified):
        raise ValueError("Repeated usage segment in measurement")
    complete_root = _complete_segment_inventory(metrics)
    assigned_segments = set()
    for original in source.get("agents") or []:
        agent = dict(original)
        if original.get("segments") is not None:
            agent["segments"] = list(original["segments"])
        agents.append(agent)
        scope = {field: agent[field] for field in ("agent_id", *ACTOR_SCOPE) if agent.get(field) is not None}
        actor_segments = _segment_ids(agent)
        if assigned_segments & actor_segments:
            raise ValueError("Usage segment is assigned to multiple actors")
        assigned_segments.update(actor_segments)

        for index, part in enumerate(agent.get("segments") or []):
            part_id = part.get("id")
            root = by_id.get(part_id)
            if complete_root and part_id and root is None:
                raise ValueError("Actor segment is outside the complete run inventory")
            if any(view.get(field) not in (None, value)
                   for view in (part, root or {}) for field, value in scope.items()):
                raise ValueError("Usage segment disagrees with its actor scope")
            if not part_id:
                unidentified.append(part)
                continue
            part = part | scope
            if root is not None:
                part = _merge_segment_views(root, part)
            by_id[part_id] = part
            agent["segments"][index] = part
    expected = source.get("expected_segments")
    if expected is not None and len(by_id) > expected:
        raise ValueError("Known usage segment IDs exceed the expected run inventory")
    if run_inventory is not None:
        metrics["segments"] = [by_id.get(part.get("id"), part) for part in run_inventory]
    if source.get("agents") is not None:
        metrics["agents"] = agents
    return metrics, (*by_id.values(), *unidentified)


def _actor_key(agent):
    return (agent["agent_id"], *(agent.get(field) for field in ACTOR_SCOPE)) if agent.get("agent_id") else None


def _validate_actor_scope(agent, segment_views):
    scope = {field: agent[field] for field in ACTOR_SCOPE if agent.get(field) is not None}
    actor, expected = agent.get("agent_id"), agent.get("expected_segments")
    if actor is None or expected is None:
        return
    owned = {part["id"] for part in segment_views if part.get("id") and part.get("agent_id") == actor
             and all(part.get(field) == value for field, value in scope.items())}
    known = owned | _segment_ids(agent)
    if len(known) > expected:
        raise ValueError("Actor coverage omits known segments in its declared scope")


def _workflow_price_basis(item, metrics, reconciled):
    if item.usd is None:
        return item.basis
    # The covered amount has already established one set of terms for all priced segments.
    terms = {key: reconciled["segments"][0][key] for key in PRICE_TERMS}
    basis = f'{terms["price_kind"]}:{terms["price_basis"]}'
    if not _matches(LABEL, basis) or item.basis not in (None, basis):
        raise ValueError("Workflow price basis disagrees with its priced segments")
    metrics.update(terms)
    return basis


def _validate_grade_coverage(record):
    coverage = record.get("coverage") or {}
    passed, checked, total = (coverage.get(key) for key in ("passed", "checked", "total"))
    if (passed is not None and checked is not None and passed > checked
            or total is not None and any(count is not None and count > total for count in coverage.values())):
        raise ValueError("Inconsistent grade coverage")


def _validate_checkpoints(metrics):
    checkpoint = metrics.get("checkpoint")
    ancestors = metrics.get("checkpoint_ancestors") or []
    grade = metrics.get("provisional_grade")
    if checkpoint is None and not ancestors and grade is None:
        return
    records = [checkpoint, *ancestors]
    if (any(not isinstance(record, dict) or not record.get("id") or not record.get("revision")
            or type(record.get("correction")) is not bool for record in records)
            or len({record["id"] for record in records}) != len(records)
            or checkpoint["correction"]
            or metrics.get("delivered_revision") not in (None, checkpoint["revision"])):
        raise ValueError("Invalid workflow checkpoint lineage")
    if grade is not None:
        if (grade.get("score") is None or not any(
                entry["correction"] and (entry["id"], entry["revision"]) == (grade.get("checkpoint_id"), grade.get("revision"))
                for entry in ancestors
        )):
            raise ValueError("Provisional grade must belong to a prior corrected checkpoint")
        _validate_grade_coverage(grade)


def _normalize(item):
    if not isinstance(item, Observation):
        raise ValueError("Expected a measurement observation")
    for value in (item.uid, item.condition, item.variant, item.client, item.provider):
        if not _matches(LABEL, value):
            raise ValueError("Invalid measurement identifier")
    if (not isinstance(item.task, str) or item.task.count("/") != 1
            or not all(_matches(LABEL, part) for part in item.task.split("/"))):
        raise ValueError("Invalid measurement task")
    if not _matches(REVISION, item.revision) or not _matches(DIGEST, item.match):
        raise ValueError("Invalid measurement revision or comparison digest")
    if not _matches(UTC, item.at):
        raise ValueError("Expected an ISO UTC measurement timestamp")
    at = datetime.fromisoformat(item.at).isoformat(timespec="microseconds").replace("+00:00", "Z")
    if item.kind not in KINDS or item.status not in STATUSES or not _nonnegative_integer(item.order):
        raise ValueError("Invalid measurement kind, status or team order")
    if (type(item.team) is not tuple or not item.team
            or any(type(member) is not tuple or len(member) != 3
                   or not all(_matches(LABEL, field) for field in member) for member in item.team)
            or item.team[0][0] != "coordinator" or len(set(item.team)) != len(item.team)):
        raise ValueError("Invalid requested team")
    if (not _valid_decimal(item.usd) or not _valid_decimal(item.score, 100)
            or (item.basis is not None and not _matches(LABEL, item.basis))):
        raise ValueError("Invalid cost, price basis or grade")
    if (type(item.verified) is not bool or (item.accepted is not None and type(item.accepted) is not bool)
            or (item.critical is not None and not _nonnegative_integer(item.critical))):
        raise ValueError("Invalid measurement evidence status")
    graded_workflow = item.kind == "workflow" and item.status in GRADED
    pending_workflow = item.kind == "workflow" and item.status == "unverified"
    if (item.status in GRADED and not item.verified
            or item.kind == "decision" and item.status in GRADED and item.score is None
            or item.status not in GRADED and item.score is not None and not pending_workflow
            or (graded_workflow or pending_workflow and item.score is not None) and item.critical is None):
        raise ValueError("Grade requires complete verified evidence")
    try:
        metrics = thaw_metrics(item.details)
        if freeze_metrics(metrics) != item.details:
            raise ValueError
    except ValueError:
        raise ValueError("Invalid frozen measurement metrics") from None
    _validate_segment_counts(metrics)
    _validate_checkpoints(metrics)
    for agent in metrics.get("agents") or []:
        _validate_segment_counts(agent)
    reconciled, segment_views = _reconcile_segment_views(metrics)
    is_workflow = item.kind == "workflow"
    _validate_segment_totals(reconciled, _aggregate_values(reconciled, item.usd), workflow=is_workflow)
    agents = reconciled.get("agents") or []
    identified = [key for agent in agents if (key := _actor_key(agent)) is not None]
    if len(set(identified)) != len(identified):
        raise ValueError("Repeated actor scope in measurement")
    for agent in agents:
        _validate_actor_scope(agent, segment_views)
        _validate_segment_totals(agent, _aggregate_values(agent), workflow=is_workflow)
    basis = _workflow_price_basis(item, metrics, reconciled) if is_workflow else item.basis
    _validate_grade_coverage(metrics)
    if graded_workflow and (item.score is None or item.accepted is None or not metrics.get("decisions_hash")
                            or _effective_team(item) is None):
        raise ValueError("A complete workflow requires grade, acceptance, decisions and observed team evidence")
    return replace(item, at=at, basis=basis, team=(item.team[0], *sorted(item.team[1:])),
                   details=freeze_metrics(metrics))


def _complete(item):
    return item.status in GRADED


def _key(item):
    return item.kind, item.task, item.condition, item.provider, item.variant, item.team


def _comparison(item):
    return item.kind, item.task, item.condition, item.provider, item.client, item.match


def _effective_team(item):
    metrics = thaw_metrics(item.details)
    agents = metrics.get("agents") or []
    if not agents and len(item.team) == 1:
        agents = [{"role": "coordinator", **metrics}]
    workflow = item.kind == "workflow"
    roles = {role for role, _, _ in item.team}
    if workflow and (len(roles) != len(item.team) or {agent.get("role") for agent in agents} != roles):
        return None
    effective = []
    for role, model, effort in item.team:
        actors = [agent for agent in agents if agent.get("role") == role]
        matches = [agent for agent in actors if agent.get("requested_model") in (None, model)
                   and agent.get("requested_effort") in (None, effort)]
        if actors and (not matches or workflow and len(matches) != len(actors)):
            return None
        observed = {(agent.get("observed_model"), agent.get("observed_effort")) for agent in matches}
        if workflow or effort == "default":
            if not observed or any(not seen_model or not seen_effort or seen_effort == "default"
                                   for seen_model, seen_effort in observed):
                return None
        if workflow and any(seen_model != model or effort not in ("default", seen_effort)
                            for seen_model, seen_effort in observed):
            return None
        assignments = {(seen_model or model, seen_effort or effort) for seen_model, seen_effort in observed}
        if len(assignments) > 1:
            return None
        effective.append((role, *(next(iter(assignments)) if assignments else (model, effort))))
    return tuple(sorted(effective))


def eligible(item):
    """Whether a workflow has a complete independent grade and human acceptance."""
    try:
        item = _normalize(item)
    except (ValueError, DecimalException):
        return False
    return (item.kind == "workflow" and item.status == "pass"
            and item.accepted is True and item.critical == 0)


def _segment_ids(record):
    return {part["id"] for part in record.get("segments") or [] if part.get("id")}


def _segment_total(record, field, category=None, *, partial=False):
    total = Decimal(0)
    segments = record.get("segments") or []
    if not segments:
        return None
    if field == "usd":
        for key in PRICE_TERMS:
            terms = {item[key] for item in (record, *segments) if item.get(key) is not None}
            if len(terms) > 1:
                return None
    for segment in segments:
        # Workflow timelines can record an execution failure even when no usage was collected.
        default = 0 if field == "failures" and "usage_observed" in segment else None
        value = segment.get(field, default)
        if category is not None:
            value = (value or {}).get(category)
        if not segment.get("id") or value is None:
            if partial:
                continue
            return None
        total = _difference(total, Decimal(value).copy_negate())
    return total


def _covered_total(record, field, category=None):
    if not _complete_segment_inventory(record):
        return None
    segments = record["segments"]
    if field in FINALIZED_USAGE and not all(part.get("complete") is True for part in segments):
        return None
    if field == "usd" and any(part.get(key) is None for part in segments for key in PRICE_TERMS):
        return None
    return _segment_total(record, field, category)


def _timeline_grew(old, new):
    prior, current = old.get("expected_segments"), new.get("expected_segments")
    return prior is not None and current is not None and current > prior


def _execution_grew(old, new):
    return _timeline_grew(old, new) or _segment_ids(old) < _segment_ids(new)


def _usage_coverage_lost(old, new, field, category=None):
    return _execution_grew(old, new) and _covered_total(new, field, category) is None


def _resumed_usage(old, new, field, before, after, category=None):
    if after is None:
        return (_covered_total(old, field, category) == Decimal(before)
                and _usage_coverage_lost(old, new, field, category))
    return Decimal(after) >= Decimal(before) and _covered_total(new, field, category) == Decimal(after)


def _price_term_is_retained(old, key, value):
    segments = old.get("segments") or []
    return bool(segments) and all(part.get("usd") is not None and part.get(key) == value for part in segments)


def _basis_is_retained(old, basis):
    segments = old.get("segments") or []
    return bool(segments) and all(
        part.get("price_basis") and part.get("price_date") and part.get("price_kind")
        and basis in (part["price_basis"], f'{part["price_kind"]}:{part["price_basis"]}')
        for part in segments
    )


def _resumed_metric(old, new, key):
    before, after = old[key], new.get(key)
    if before is None:
        return False
    if key in ADDITIVE_USAGE:
        return _resumed_usage(old, new, key, before, after)
    if key == "usage":
        return all(value is None or value == (after or {}).get(category)
                   or _resumed_usage(old, new, key, value, (after or {}).get(category), category)
                   for category, value in before.items())
    if key in PRICE_TERMS:
        return (after is None and new.get("usd") is None
                and _usage_coverage_lost(old, new, "usd")
                and _price_term_is_retained(old, key, before))
    if after is None:
        return False
    if key == "expected_segments":
        return after >= before
    if key == "attempts":
        prior_expected, expected = old.get("expected_segments"), new.get("expected_segments")
        if prior_expected is not None and expected is not None:
            additional_attempts = expected - prior_expected
        else:
            additional_attempts = len(set(_segment_attempt_ids(new)) - set(_segment_attempt_ids(old)))
        return 0 <= after - before <= additional_attempts
    if key == "elapsed_seconds":
        return _execution_grew(old, new) and Decimal(after) >= Decimal(before)
    if key in ("observed_segments", "finalized_segments", "priced_segments"):
        return new.get("segments") is not None and after >= before
    return False


def _extends_actor_inventory(old, new, *, resuming):
    identified = {key: agent for agent in old if (key := _actor_key(agent)) is not None}
    by_key = {key: agent for agent in new if (key := _actor_key(agent)) is not None}
    for key, agent in identified.items():
        if key not in by_key or not _extends_metrics(agent, by_key[key], resuming=resuming):
            return False
    remaining = [agent for agent in new if _actor_key(agent) not in identified]
    for agent in old:
        if _actor_key(agent) is not None:
            continue
        if agent in remaining:
            remaining.remove(agent)
            continue
        match = next((index for index, candidate in enumerate(remaining)
                      if _extends_metrics(agent, candidate, resuming=resuming)), None)
        if match is None:
            return False
        del remaining[match]
    return True


def _extends_metrics(old, new, field="", *, resuming=False):
    if old is None or old == new:
        return True
    if isinstance(old, dict) and isinstance(new, dict):
        if field == "coverage":
            progressing = ("graded", "checked", "passed", "critical")
            return all(key in new and (value in (None, new[key])
                       or key in progressing and new[key] is not None and new[key] >= value)
                       for key, value in old.items())
        return all(_extends_metrics(value, new.get(key), key, resuming=resuming)
                   or resuming and _resumed_metric(old, new, key) for key, value in old.items())
    if isinstance(old, list) and isinstance(new, list):
        if field == "agents":
            return _extends_actor_inventory(old, new, resuming=resuming)
        if field == "segments" and all(record.get("id") for record in old + new):
            by_id = {record["id"]: record for record in new}
            return all(_extends_metrics(record, by_id.get(record["id"]), resuming=resuming) for record in old)
        return len(old) <= len(new) and all(_extends_metrics(a, b, resuming=resuming) for a, b in zip(old, new))
    if field in DECIMAL_SEGMENT_FIELDS and new is not None:
        return Decimal(old) == Decimal(new)
    return (field == "status" and old == "unverified" and new in GRADED
            or resuming and field in {"complete", "usage_observed"} and old is False and new is True)


def _checkpoint_progress(before, after):
    """Match adapter-validated checkpoints. Prefix IDs alone carry no trust."""
    old, new = before.get("checkpoint"), after.get("checkpoint")
    prior = before.get("checkpoint_ancestors") or []
    later = after.get("checkpoint_ancestors") or []
    if not old or not new or old == new:
        return False, False
    if len(later) <= len(prior):
        return False, False
    if any((old_entry["id"], old_entry["revision"]) != (new_entry["id"], new_entry["revision"])
           or old_entry["correction"] and not new_entry["correction"]
           for old_entry, new_entry in zip(prior, later)):
        return False, False
    ancestor = later[len(prior)]
    matches = (ancestor["id"], ancestor["revision"]) == (old["id"], old["revision"])
    return matches, matches and ancestor["correction"]


def _extends(old, new):
    # A late assessment may establish missing facts. Already observed execution and grade facts persist.
    before, _ = _reconcile_segment_views(thaw_metrics(old.details))
    after, _ = _reconcile_segment_views(thaw_metrics(new.details))
    workflow = old.kind == "workflow"
    progressed, correction = _checkpoint_progress(before, after) if workflow else (False, False)
    corrected = (correction and not _complete(old) and old.accepted is None
                 and (new.status in {"interrupted", "error"}
                      or before["checkpoint"]["revision"] != after["checkpoint"]["revision"]))
    if before.get("checkpoint") is not None and before.get("checkpoint") != after.get("checkpoint") and not progressed:
        return False
    if before.get("checkpoint") == after.get("checkpoint") and before.get("checkpoint_ancestors") != after.get("checkpoint_ancestors"):
        return False
    same_checkpoint = before.get("checkpoint") is not None and before["checkpoint"] == after.get("checkpoint")
    resuming = workflow and not _complete(old) and (
        progressed or same_checkpoint or old.status == "interrupted" and before.get("checkpoint") is None
    )
    facts = ("score", "accepted")
    if any(getattr(old, name) not in (None, getattr(new, name)) for name in facts) and not corrected:
        return False
    if old.usd not in (None, new.usd) and not (resuming and _resumed_usage(before, after, "usd", old.usd, new.usd)):
        return False
    if old.basis not in (None, new.basis) and not (
        resuming and new.basis is None and old.usd is not None and new.usd is None
        and _basis_is_retained(before, old.basis)
    ):
        return False
    if (old.critical is not None
            and (new.critical is None or new.critical < old.critical
                 or _complete(old) and new.critical != old.critical)) and not corrected:
        return False
    recoverable_error = workflow and old.status == "error" and progressed
    if old.status != new.status and not (old.status == "interrupted" or recoverable_error or corrected
                                        or old.status == "unverified" and _complete(new)):
        return False
    if old.verified and not new.verified and not corrected:
        return False
    if old.match != new.match and not (
        workflow and not _complete(old)
        and "decisions_hash" in before and (
            corrected or before["decisions_hash"] is None and after.get("decisions_hash")
        )
    ):
        return False
    for metrics in (before, after):
        for field in ("checkpoint", "checkpoint_ancestors", "provisional_grade"):
            metrics.pop(field, None)
        if corrected:
            for field in ("delivered_revision", "assessment_hash", "coverage", "checks", "decisions_hash"):
                metrics.pop(field, None)
    return (replace(new, match=old.match, status=old.status, verified=old.verified, critical=old.critical,
                    details=old.details, usd=old.usd, basis=old.basis, **{name: getattr(old, name) for name in facts}) == old
            and _extends_metrics(before, after, resuming=resuming))


def _retain_provisional_grade(old, new):
    before, after = thaw_metrics(old.details), thaw_metrics(new.details)
    if new.kind != "workflow" or _complete(new) or new.score is not None:
        return new
    prior_grade = before.get("provisional_grade")
    _, correction = _checkpoint_progress(before, after)
    if correction and old.score is not None and before.get("delivered_revision"):
        prior_grade = {
            "checkpoint_id": before["checkpoint"]["id"], "revision": before["delivered_revision"],
            "assessment_hash": before.get("assessment_hash"), "score": old.score,
            "verified": old.verified, "critical": old.critical, "coverage": before.get("coverage"),
        }
    if prior_grade:
        after["provisional_grade"] = prior_grade
        return replace(new, details=freeze_metrics(after))
    return new


def _difference(value, prior):
    if value is None or prior is None:
        return None
    if not value:
        return prior.copy_negate() if prior else Decimal(0)
    if not prior:
        return value
    precision = max(value.adjusted(), prior.adjusted()) - min(value.as_tuple().exponent,
                                                              prior.as_tuple().exponent) + 2
    with localcontext(Context(prec=precision)):
        return value - prior


def _compatible_prices(item, prior):
    current_metrics, prior_metrics = thaw_metrics(item.details), thaw_metrics(prior.details)
    current_parts, prior_parts = [
        [part for part in _reconcile_segment_views(record)[1] if part.get("usd") is not None]
        for record in (current_metrics, prior_metrics)
    ]
    workflow = item.kind == "workflow"
    for field in PRICE_TERMS:
        current = {part[field] for part in (current_metrics, *current_parts) if part.get(field) is not None}
        previous = {part[field] for part in (prior_metrics, *prior_parts) if part.get(field) is not None}
        if len(current | previous) > 1 or workflow and (not current or not previous):
            return False
    return True


def _delta(item, prior):
    if prior is None:
        return None
    cost = None
    if (item.usd is not None and prior.usd is not None and item.basis and item.basis == prior.basis
            and _compatible_prices(item, prior)):
        cost = _difference(item.usd, prior.usd)
    return Delta(prior.uid, cost, _difference(item.score, prior.score))


def _retained(snapshot):
    return tuple(row.observation for row in snapshot.rows) + snapshot.partials


def _prior_run(item, retained, old_row):
    team = _effective_team(item)
    earlier = [old for old in retained if old.at < item.at and _key(old) == _key(item)
               and _comparison(old) == _comparison(item) and team is not None
               and _effective_team(old) == team]
    if old_row is not None and old_row.observation.uid == item.uid and old_row.previous_run is not None:
        # Keep the original baseline when its full observation is no longer available.
        source = next((old for old in earlier if old.uid == old_row.previous_run.uid), None)
        return _delta(item, source) if source is not None else old_row.previous_run
    return _delta(item, max(earlier, key=lambda old: old.at, default=None))


def _refresh_rows(complete, prior, retained):
    by_condition = {}
    rows = []
    def team_order(item):
        return item.kind, item.task, item.condition, item.provider, item.order, item.variant, item.team

    for item in sorted(complete.values(), key=team_order):
        earlier = by_condition.setdefault((*_comparison(item), item.revision), [])
        if earlier and earlier[-1][0].order == item.order:
            raise ValueError("Comparable team variants must have distinct order positions")
        team = _effective_team(item)
        prior_team = next((other for other, effective in reversed(earlier)
                           if team is not None and effective is not None and effective != team), None)
        earlier.append((item, team))
        old = prior.get(_key(item))
        previous_run = old.previous_run if old and old.observation == item else _prior_run(item, retained, old)
        rows.append(Row(item, _delta(item, prior_team), previous_run))
    return tuple(rows)


def update(previous: Snapshot, incoming: Iterable[Observation],
           history: Iterable[Snapshot] = ()) -> Snapshot | Rejected:
    """Refresh only evidenced rows, using complete prior editions for repeat deltas.

    Previous and history are validated snapshots. Supply verified editions newest first.
    """
    try:
        updates = sorted((_normalize(item) for item in incoming), key=lambda item: item.at)
        editions = (previous, *history)
        prior = {_key(row.observation): row for row in previous.rows}
        complete = {key: row.observation for key, row in prior.items()}
        partials = {_key(item): item for item in previous.partials}
        known = {}
        for edition in editions:
            for item in _retained(edition):
                known.setdefault(item.uid, item)
        # Keep the pre-update editions as the sole sources of repeat baselines.
        retained = tuple(item for item in known.values() if _complete(item))
        for item in updates:
            old = known.get(item.uid)
            if old is not None:
                if item == old or _extends(item, old):
                    continue
                if not _extends(old, item):
                    raise ValueError("Conflicting evidence for a measurement UID")
                item = _retain_provisional_grade(old, item)
            key = _key(item)
            target = complete if _complete(item) else partials
            current = target.get(key)
            if current is not None and current.uid != item.uid and item.at <= current.at:
                raise ValueError("Cannot replace a measurement with stale evidence")
            target[key] = known[item.uid] = item
            if _complete(item) and key in partials and partials[key].uid == item.uid:
                del partials[key]
        rows = _refresh_rows(complete, prior, retained)
        return Snapshot(rows, tuple(sorted(partials.values(), key=_key)))
    except ValueError as error:
        return Rejected(str(error))
    except DecimalException:
        return Rejected("Cannot compute the measurement difference exactly")
