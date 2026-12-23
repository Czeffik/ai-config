"""Generate public measurement summaries from a validated snapshot."""

from collections import Counter

from domain.measurements import eligible
from domain.metric_fields import thaw_metrics


MISSING = "—"
DELTAS = ["Δ team USD", "Δ team points", "Δ prior run USD", "Δ prior run points"]
SUMMARY = (
    "A dash marks unavailable evidence. The [full report](latest.json) includes "
    "all conditions, source IDs, evidence coverage and usage. Coverage shows checks reviewed over total. "
    "See the [evaluation guide](../../documentation/evaluations.md) for methods."
)


def _number(value):
    return MISSING if value is None else str(value)


def _signed(value):
    return MISSING if value is None else format(value, "+").replace("-", "−")


def _pair(model, effort):
    return f"{model or MISSING} / {effort or MISSING}"


def _assignments(item, details):
    agents = details.get("agents") or []
    if not agents and len(item.team) == 1:
        agents = [{"role": "coordinator", **details}]
    show_roles = item.kind != "decision" or len(item.team) != 1
    assignments = []
    for role, _, _ in item.team:
        pairs = sorted({_pair(agent.get("observed_model"), agent.get("observed_effort"))
                        for agent in agents if agent.get("role") == role})
        observed = " · ".join(pairs) if pairs else MISSING
        assignments.append(f"{role}: {observed}" if show_roles else observed)
    return "<br>".join(assignments)


def _grade_coverage(details):
    coverage = details.get("coverage") or {}
    if not coverage:
        return MISSING
    count = coverage.get("checked", coverage.get("graded"))
    return f"{_number(count)}/{_number(coverage.get('total'))}"


def _acceptance(item):
    return {True: "Accepted", False: "Declined", None: "Unverified"}[item.accepted]


def _values(item, kind):
    details = thaw_metrics(item.details)
    values = [item.variant]
    if kind != "decision":
        values.append(item.condition)
    if kind == "workflow":
        values.append(item.provider)
    values.extend([_assignments(item, details), item.status])
    if kind in ("workflow", "delivery"):
        values.append(_acceptance(item))
    values.extend([_number(item.critical), _grade_coverage(details), _number(item.usd), _number(item.score)])
    if kind == "workflow":
        values.append("Yes" if eligible(item) else "No")
    return values


def _row(values):
    return "| " + " | ".join(values) + " |"


def _observations_table(rows, partials, kind):
    header = ["Team"]
    if kind != "decision":
        header.append("Condition")
    if kind == "workflow":
        header.append("Provider")
    header.extend(["Observed model / effort", "Result"])
    if kind in ("workflow", "delivery"):
        header.append("Acceptance")
    header.extend(["Critical failures", "Coverage", "Cost USD", "Score / 100"])
    if kind == "workflow":
        header.append("Recommendation eligible")
    if rows:
        header.extend(DELTAS)
    lines = [_row(header), _row(["---"] * len(header))]
    for row in rows:
        values = _values(row.observation, kind)
        for delta in (row.previous_team, row.previous_run):
            values.extend((_signed(delta.usd), _signed(delta.score)) if delta else (MISSING, MISSING))
        lines.append(_row(values))
    lines.extend(_row(_values(item, kind)) for item in partials)
    return lines


def _task_sections(snapshot, advice, kind, *, collapsed=False):
    rows = {}
    partials = {}
    for row in snapshot.rows:
        if row.observation.kind == kind:
            rows.setdefault(row.observation.task, []).append(row)
    for item in snapshot.partials:
        if item.kind == kind:
            partials.setdefault(item.task, []).append(item)
    lines = []
    for task in sorted(rows.keys() | partials.keys()):
        if collapsed:
            lines.extend(["<details>", f"<summary>{task}</summary>", ""])
        else:
            lines.extend([f"### {task}", ""])
        measured, pending = rows.get(task, []), partials.get(task, [])
        if kind == "decision":
            applied = "rules" if task.startswith("rules/") else "skill"
            measured = [row for row in measured if row.observation.condition == applied]
            pending = [item for item in pending if item.condition == applied]
            if measured or pending:
                lines.extend([f"Condition `{applied}`", ""])
            else:
                lines.extend([f"The applied condition (`{applied}`) is unmeasured.", ""])
        if measured:
            lines.extend([*_observations_table(measured, [], kind), ""])
        if pending:
            lines.extend(["Partial or unverified observations", "",
                          *_observations_table([], pending, kind), ""])
        entry = advice.get(f"{kind}/{task}")
        lines.extend([entry["text"] if entry else "Advice pending.", ""])
        if collapsed:
            lines.extend(["</details>", ""])
    return lines


def _decision_summary(snapshot):
    counts = Counter(row.observation.status for row in snapshot.rows if row.observation.kind == "decision")
    partial = sum(item.kind == "decision" for item in snapshot.partials)
    if not counts and not partial:
        return "Decision probes are unmeasured."
    return (f"{counts['pass']} passing and {counts['fail']} failing decisions across all conditions. "
            f"{partial} observations have partial or unverified evidence.")


def _historical_sources(groups):
    revisions = sorted({group["source_revision"] for group in groups.values()})
    if not revisions:
        return []
    origin = "https://github.com/Czeffik/ai-config"
    links = ", ".join(f"[{revision[:12]}]({origin}/tree/{revision}/tests/evals)" for revision in revisions)
    return [f"Original measurement groups and coverage are recorded in [latest.json](latest.json). "
            f"Historical evidence is preserved at {links}.", ""]


def pages(snapshot, advice, groups=None):
    """Render the canonical two-page Markdown view without external effects."""
    history = _historical_sources(groups or {})
    workflows = _task_sections(snapshot, advice, "workflow")
    teams = _task_sections(snapshot, advice, "delivery")
    decisions = _task_sections(snapshot, advice, "decision", collapsed=True)
    diagnostics = _task_sections(snapshot, advice, "diagnostic", collapsed=True)
    readme = [
        "# Evaluation results", "", "## Deliver-task workflows", "",
        *(workflows or ["Deliver-task workflow performance is unmeasured.", ""]),
        SUMMARY, "", "[Decision probes and research diagnostics](skills.md).", "",
        "## Implementation team experiments", "",
        "Java and Shuttle implementation team trials use separate grading and acceptance evidence.", "",
        *(teams or ["Implementation team experiments are unmeasured.", ""]),
        *history,
    ]
    skills = [
        "# Skill evaluation results", "", SUMMARY, "",
        "[Workflow comparisons and implementation team experiments](README.md).", "",
        "## Decision probes", "",
        "Deliver-task decision probes measure individual assistant decisions.", "",
        _decision_summary(snapshot), "",
        *(["Control observations are included in [the full report](latest.json).", ""] if decisions else []),
        *decisions,
        "## Research diagnostics", "",
        *(diagnostics or ["Research diagnostics are unmeasured.", ""]),
        *history,
    ]
    return {"README.md": "\n".join(readme).rstrip() + "\n",
            "skills.md": "\n".join(skills).rstrip() + "\n"}
