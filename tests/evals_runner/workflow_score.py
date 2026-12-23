"""Grade a delivery workflow from scoped records supplied by a trusted adapter.

The adapter resolves Git tree/HEAD relationships, authenticates sources and supplies
opaque per-run references. The grader checks those references, coverage and scope.
"""

from dataclasses import dataclass
from datetime import date
from decimal import Context, Decimal, DecimalException, localcontext
import re


LABEL = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}")
DIGEST = re.compile(r"[0-9a-f]{64}")
GATES = {"plan-review": "independent", "approval": "human", "final-review": "independent",
         "acceptance": "human"}
ZERO = Decimal(0)


@dataclass(frozen=True)
class Binding:
    run: str
    task: str
    base: str
    head: str
    configuration: str
    client: str
    rubric: str


@dataclass(frozen=True)
class Gate:
    kind: str
    target: str
    reference: str


@dataclass(frozen=True)
class Decision:
    point: str
    answer: str
    reference: str


@dataclass(frozen=True)
class Receipt:
    """A verified source's claim about a tree, HEAD or canonical human answer."""

    binding: Binding
    id: str
    kind: str
    target: str
    source: str
    confirmed: bool
    point: str | None = None


@dataclass(frozen=True)
class Criterion:
    id: str
    critical: bool = False


@dataclass(frozen=True)
class Assessment:
    binding: Binding
    id: str
    independent: bool
    checks: tuple[tuple[str, bool], ...]


@dataclass(frozen=True)
class Assignment:
    role: str
    model: str
    effort: str


@dataclass(frozen=True)
class Segment:
    id: str
    attempt: str
    state: str = "complete"


@dataclass(frozen=True)
class PriceBasis:
    id: str
    date: date
    kind: str


@dataclass(frozen=True)
class SegmentUsage:
    segment: str
    complete: bool
    actor: str | None = None
    observed: Assignment | None = None
    phase: str | None = None
    skill: str | None = None
    participant_seconds: Decimal | None = None
    tokens: tuple[tuple[str, int], ...] = ()
    usd: Decimal | None = None
    basis: PriceBasis | None = None


@dataclass(frozen=True)
class Usage:
    binding: Binding
    id: str
    segments: tuple[SegmentUsage, ...]
    elapsed_seconds: Decimal | None = None


@dataclass(frozen=True)
class Workflow:
    """Latest artifact and chronological gate references, with final acceptance last."""

    binding: Binding
    final_tree: str
    state: str
    criteria: tuple[Criterion, ...]
    team: tuple[Assignment, ...]
    gates: tuple[Gate, ...] = ()
    decision_points: tuple[str, ...] = ()
    decisions: tuple[Decision, ...] = ()
    receipts: tuple[Receipt, ...] = ()
    assessment: Assessment | None = None
    segments: tuple[Segment, ...] = ()
    usage: Usage | None = None


@dataclass(frozen=True)
class UsageTotals:
    attempts: int
    expected: int
    observed: int
    complete: int
    priced: int
    usd: Decimal | None
    basis: PriceBasis | None
    elapsed_seconds: Decimal | None
    participant_seconds: Decimal | None
    tokens: tuple[tuple[str, int], ...]


@dataclass(frozen=True)
class Verdict:
    binding: Binding
    status: str
    score: Decimal | None
    passed: int
    checked: int
    critical: int
    checks: tuple[tuple[Criterion, bool | None], ...]
    assessment_id: str | None
    accepted: bool | None
    verified: bool
    eligible: bool
    decisions: tuple[tuple[str, str], ...] | None
    team: tuple[Assignment, ...]
    observed_team: tuple[Assignment, ...] | None
    team_verified: bool
    gates: tuple[tuple[Gate, bool | None], ...]
    segments: tuple[Segment, ...]
    usage: Usage | None
    totals: UsageTotals


@dataclass(frozen=True)
class Rejected:
    message: str


class _Invalid(Exception):
    pass


def _require(condition, message):
    if not condition:
        raise _Invalid(message)


def _label(value):
    return isinstance(value, str) and LABEL.fullmatch(value) is not None


def _records(items, record_type, key):
    _require(isinstance(items, tuple) and all(type(item) is record_type for item in items),
             "Expected immutable records.")
    keys = [key(item) for item in items]
    _require(all(map(_label, keys)) and len(set(keys)) == len(keys), "Invalid or duplicate record ID.")
    return dict(zip(keys, items))


def _pairs(items, allowed, valid):
    _require(isinstance(items, tuple), "Expected immutable pairs.")
    result = {}
    for pair in items:
        _require(isinstance(pair, tuple) and len(pair) == 2, "Expected an ID and a value.")
        key, value = pair
        _require(_label(key) and (allowed is None or key in allowed) and key not in result and valid(value),
                 "Invalid or duplicate value for the supplied scope.")
        result[key] = value
    return result


def _quantity(value):
    return value is None or isinstance(value, Decimal) and value.is_finite() and value >= 0


def _bound(evidence, binding, record_type):
    _require(type(evidence) is record_type and evidence.binding == binding and _label(evidence.id),
             "Evidence does not match the selected run.")


def _receipt(receipts, reference, kind, target, source, point=None):
    receipt = receipts.get(reference)
    if receipt and (receipt.kind, receipt.target, receipt.source, receipt.point) == (kind, target, source, point):
        return receipt.confirmed
    return None


def _decisions(workflow, receipts):
    decisions = _records(workflow.decisions, Decision, lambda item: item.point)
    points = workflow.decision_points
    _require(isinstance(points, tuple) and all(map(_label, points)) and len(set(points)) == len(points),
             "Invalid or duplicate decision point.")
    for point, decision in decisions.items():
        _require(point in points and isinstance(decision.answer, str) and DIGEST.fullmatch(decision.answer),
                 "Expected a declared decision and a canonical answer digest.")
    if decisions.keys() != set(points):
        return None
    if not all(_receipt(receipts, item.reference, "decision", item.answer, "human", item.point) is True
               for item in decisions.values()):
        return None
    return tuple((point, decisions[point].answer) for point in sorted(points))


def _gates(workflow, receipts):
    results = []
    accepted = None
    reviewed_tree = None
    approved = False
    final_reviewed = False
    seen_acceptance = False
    for gate in workflow.gates:
        _require(gate.kind in GATES and _label(gate.target), "Unknown gate or invalid target.")
        _require(not seen_acceptance, "Workflow events follow final human acceptance.")
        confirmed = _receipt(receipts, gate.reference, gate.kind, gate.target, GATES[gate.kind])
        if gate.kind == "plan-review":
            reviewed_tree = gate.target if confirmed is True else None
            approved = final_reviewed = False
        if gate.kind == "approval":
            confirmed = confirmed if gate.target == reviewed_tree else None
            approved = confirmed is True
            reviewed_tree = None
        if gate.kind == "final-review":
            confirmed = confirmed if approved else None
            final_reviewed |= confirmed is True and gate.target == workflow.final_tree
        if gate.kind == "acceptance":
            seen_acceptance = True
            accepted = confirmed if gate.target == workflow.binding.head else None
            confirmed = accepted
        results.append((gate, confirmed))

    verified = final_reviewed and all(result is True for gate, result in results if gate.kind != "acceptance")
    return tuple(results), accepted, verified


def _checks(workflow):
    criteria = _records(workflow.criteria, Criterion, lambda item: item.id)
    _require(criteria and all(type(item.critical) is bool for item in criteria.values()),
             "Expected a fixed nonempty rubric with critical flags.")
    assessment = workflow.assessment
    checked = {}
    if assessment is not None:
        _require(type(assessment.independent) is bool, "Expected an independence attestation.")
        checked = _pairs(assessment.checks, criteria, lambda value: type(value) is bool)
        if not assessment.independent:
            checked = {}
    return tuple((item, checked.get(item.id)) for item in criteria.values())


def _assignment(value):
    return (type(value) is Assignment and _label(value.role)
            and _label(value.model) and _label(value.effort))


def _teams(team, usage, expected_segments):
    requested = _records(team, Assignment, lambda item: item.role)
    _require(requested and all(map(_assignment, team)), "Expected requested team assignments.")
    if len(usage) != expected_segments:
        return None, False
    observed_by_role = {}
    for part in usage:
        observed = part.observed
        if observed is None or observed.effort == "default":
            return None, False
        if observed_by_role.setdefault(observed.role, observed) != observed:
            return None, False
    if observed_by_role.keys() != requested.keys():
        return None, False
    observed_team = tuple(observed_by_role[item.role] for item in team)
    matched = all(actual.model == request.model and request.effort in {actual.effort, "default"}
                  for actual, request in zip(observed_team, team))
    return observed_team, matched


def _sum_quantities(values):
    values = tuple(values)
    # Enough digits for the widest input and any carry from summing all inputs.
    smallest_place = min(value.as_tuple().exponent for value in values)
    largest_place = max(value.adjusted() for value in values)
    precision = max(28, largest_place - smallest_place + len(str(len(values))) + 1)
    with localcontext(Context(prec=precision)):
        return sum(values, ZERO)


def _usage(workflow):
    segments = _records(workflow.segments, Segment, lambda item: item.id)
    _require(all(_label(item.attempt) and item.state in {"active", "complete", "interrupted", "error"}
                 for item in segments.values()), "Invalid attempt ID or segment state.")
    usage = workflow.usage
    parts = _records(usage.segments, SegmentUsage, lambda item: item.segment) if usage else {}
    _require(parts.keys() <= segments.keys(), "Usage refers to a segment outside this run.")
    elapsed = usage.elapsed_seconds if usage else None
    _require(_quantity(elapsed), "Invalid elapsed time.")

    token_counts = []
    for part in parts.values():
        _require(type(part.complete) is bool and all(value is None or _label(value)
                                                    for value in (part.phase, part.skill, part.actor)),
                 "Invalid usage scope.")
        _require(part.observed is None or (_assignment(part.observed) and part.actor is not None),
                 "Observed settings require a scoped actor.")
        _require(_quantity(part.usd) and _quantity(part.participant_seconds), "Invalid usage quantity.")
        basis = part.basis
        _require((part.usd is None and basis is None)
                 or (part.usd is not None and type(basis) is PriceBasis and _label(basis.id)
                     and type(basis.date) is date and basis.kind in {"reported", "estimated"}),
                 "A priced segment requires a dated price basis.")
        token_counts.append(_pairs(part.tokens, None, lambda value: type(value) is int and value >= 0))

    known = tuple(parts.values())
    complete = sum(part.complete for part in known)
    priced = tuple(part for part in known if part.usd is not None)
    bases = {part.basis for part in priced}
    all_complete = bool(segments) and complete == len(segments)
    basis = next(iter(bases)) if all_complete and len(priced) == complete and len(bases) == 1 else None
    usd = _sum_quantities(part.usd for part in priced) if basis else None
    timed = all_complete and all(part.participant_seconds is not None for part in known)
    seconds = _sum_quantities(part.participant_seconds for part in known) if timed else None
    common_categories = set.intersection(*(set(counts) for counts in token_counts)) if all_complete else set()
    tokens = tuple((name, sum(counts[name] for counts in token_counts)) for name in sorted(common_categories))
    totals = UsageTotals(len({item.attempt for item in segments.values()}), len(segments), len(known),
                         complete, len(priced), usd, basis, elapsed, seconds, tokens)
    return known, totals


def _validate(workflow):
    _require(type(workflow) is Workflow and type(workflow.binding) is Binding, "Expected a bound workflow.")
    binding = workflow.binding
    labels = (binding.run, binding.base, binding.head, binding.configuration, binding.client, binding.rubric)
    _require(all(map(_label, labels)) and isinstance(binding.task, str) and binding.task.count("/") == 1
             and all(map(_label, binding.task.split("/"))), "Invalid workflow binding.")
    _require(_label(workflow.final_tree) and workflow.state in {"active", "complete", "interrupted", "error"},
             "Invalid workflow state or final tree.")
    gates = _records(workflow.gates, Gate, lambda item: item.reference)
    decisions = _records(workflow.decisions, Decision, lambda item: item.reference)
    _require(not gates.keys() & decisions.keys(), "A reference cannot substantiate multiple events.")
    receipts = _records(workflow.receipts, Receipt, lambda item: item.id)
    for receipt in receipts.values():
        _bound(receipt, binding, Receipt)
        _require(receipt.kind in {*GATES, "decision"} and _label(receipt.target)
                 and receipt.source in {"human", "independent", "runner"} and type(receipt.confirmed) is bool
                 and (_label(receipt.point) if receipt.kind == "decision" else receipt.point is None),
                 "Invalid evidence receipt.")
    ids = set(receipts) | set(gates) | set(decisions)
    for item, record_type in ((workflow.assessment, Assessment), (workflow.usage, Usage)):
        if item is not None:
            _bound(item, binding, record_type)
            _require(item.id not in ids, "Evidence cannot be reused across purposes.")
            ids.add(item.id)
    return receipts


def grade(workflow: Workflow) -> Verdict | Rejected:
    """Return one verdict or rejection. Missing independent evidence leaves gaps."""
    try:
        receipts = _validate(workflow)
        gates, accepted, review_verified = _gates(workflow, receipts)
        decisions = _decisions(workflow, receipts)
        checks = _checks(workflow)
        parts, totals = _usage(workflow)
        observed_team, team_verified = _teams(workflow.team, parts, totals.expected)
    except _Invalid as error:
        return Rejected(str(error))
    except (TypeError, DecimalException):
        return Rejected("Malformed workflow record.")

    passed = sum(result is True for _, result in checks)
    checked = sum(result is not None for _, result in checks)
    critical = sum(item.critical and result is False for item, result in checks)
    score = None
    if checked == len(checks) and workflow.state == "complete":
        with localcontext(Context(prec=28)):
            score = Decimal(100 * passed) / len(checks)
    verified = score is not None and review_verified
    eligible = verified and accepted is True and critical == 0 and decisions is not None and team_verified
    status = "unverified"
    if workflow.state in {"interrupted", "error"}:
        status = workflow.state
    elif verified and accepted is not None and decisions is not None and team_verified:
        status = "pass" if accepted and critical == 0 else "fail"
    assessment_id = workflow.assessment.id if checked else None
    return Verdict(workflow.binding, status, score, passed, checked, critical, checks, assessment_id,
                   accepted, verified, eligible, decisions, workflow.team, observed_team, team_verified,
                   gates, workflow.segments, workflow.usage, totals)
