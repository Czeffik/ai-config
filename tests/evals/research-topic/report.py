"""Render recorded team spend, paired recommendations and individual trial outcomes."""

from collections import Counter, defaultdict
from decimal import Decimal


STATUSES = ("pass", "fail", "unverified")


def table_row(values):
    def cell(value):
        if value is None:
            return "—"
        return " ".join(str(value).splitlines()).replace("|", "\\|")

    return "| " + " | ".join(cell(value) for value in values) + " |"


def costs(rows):
    return [Decimal(str(r["cost_usd"])) for r in rows if r["cost_usd"] is not None]


def seconds(rows):
    return sum((Decimal(str(r["seconds"])) for r in rows), Decimal(0))


def batch_summary(rows):
    priced = costs(rows)
    total = sum(priced) if len(priced) == len(rows) else None
    passes = sum(r["task_status"] == "pass" for r in rows)
    errors = sum(r["execution"] != "completed" for r in rows)
    lines = [f"Recorded attempts total {len(rows)}. Client errors total {errors}.", "",
             "| Total USD | USD per passed task |", "| ---: | ---: |",
             table_row([format(total, "f") if total is not None else None,
                        format(total / passes, ".8f") if total is not None and passes else None]), "",
             "USD per passed task divides the cost of all attempts by the number of passes. "
             "Both totals require a price for every attempt.", "",
             "| Task outcome | Attempts | Priced attempts | Known USD | Total attempt seconds |",
             "| --- | ---: | ---: | ---: | ---: |"]
    for status in STATUSES:
        matching = [r for r in rows if r["task_status"] == status]
        priced = costs(matching)
        lines.append(table_row([status, len(matching), len(priced), format(sum(priced), "f") if priced else None,
                                format(seconds(matching), "f")]))
    return lines + ["", "Known USD sums priced attempts. An unverified task lacks a complete assessment. "
                    "Seconds sum elapsed time across attempts, including concurrent attempts."]


def arm_result(rows):
    """Summarize one recommendation condition using one denominator per attempt."""
    if not rows:
        return "—", None
    priced = costs(rows)
    bases = {row["price_basis"] for row in rows}
    mean_cost = sum(priced) / len(rows) if len(priced) == len(rows) and len(bases) == 1 else None
    cost_text = format(mean_cost, ".8f") if mean_cost is not None else "—"
    mean_time = seconds(rows) / len(rows)
    counts = Counter(r["task_status"] for r in rows)
    grades = ", ".join(f"{counts[s]} {s}" for s in STATUSES if counts[s])
    return f"{cost_text} / {mean_time:.2f} / {grades}", mean_cost


def comparable_inputs(trials):
    # The recommendation is varied by editing models.json in the participant checkout.
    shared_configs = {t.get("paired_config_sha256") for t in trials}
    if len(shared_configs) != 1 or not all(shared_configs):
        return False
    originals = defaultdict(set)
    for trial in trials:
        originals[trial["summary"]["recommendation"]].add(trial.get("input_sha256", {}).get("config/models.json"))
    if any(len(digests) != 1 or not all(digests) for digests in originals.values()):
        return False
    fingerprints = [{k: v for k, v in t.get("input_sha256", {}).items() if k != "config/models.json"}
                    for t in trials]
    first = fingerprints[0]
    return ("prompt.txt" in first and any(k.startswith("sources/") for k in first)
            and all(other == first for other in fingerprints[1:]))


def cost_change(trials, with_cost, without_cost):
    if with_cost is None or not without_cost:
        return None
    bases = {trial["summary"]["price_basis"] for trial in trials}
    if len(bases) != 1 or None in bases or not comparable_inputs(trials):
        return None
    return f"{(with_cost - without_cost) * 100 / without_cost:+.1f}%"


def recommendation_comparison(trials):
    groups = defaultdict(list)
    for trial in trials:
        row = trial["summary"]
        if row["recommendation"] in ("present", "absent"):
            key = (row["case"], row["provider"], row.get("client"), row["requested_model"],
                   row["requested_effort"], trial.get("requested_child_effort"))
            groups[key].append(trial)
    if not groups:
        return []
    lines = ["## With and without the skill recommendation", "",
             "Each cell gives mean team USD per attempt, mean seconds per attempt and task verdict counts. "
             "The percentage compares mean cost with the recommendation to mean cost without it. "
             "A negative value means lower observed spending with the recommendation. "
             "A percentage requires two fully priced arms, a common price basis, matching recorded "
             "prompt and source inputs, and matching model settings after removing the active provider's "
             "skill recommendation. Repeats within each arm must use the same original model configuration. "
             "A zero baseline has no percentage change."]
    section = None
    for key, matched in sorted(groups.items(), key=lambda item: tuple(v or "" for v in item[0])):
        scenario, provider, client, model, effort, child_effort = key
        if key[:3] != section:
            section = key[:3]
            lines.extend(["", f"### {scenario} · {provider} · {client or 'unknown client'}", "",
                          "| Coordinator | Effort | Child effort requested | With · USD / s / grades "
                          "| Without · USD / s / grades | Change vs. without |",
                          "| --- | --- | --- | --- | --- | ---: |"])
        arms = defaultdict(list)
        for trial in matched:
            row = trial["summary"]
            arms[row["recommendation"]].append(row)
        with_cell, with_cost = arm_result(arms["present"])
        without_cell, without_cost = arm_result(arms["absent"])
        lines.append(table_row([model, effort, child_effort, with_cell, without_cell,
                                cost_change(matched, with_cost, without_cost)]))
    return lines


def attempt_table(trials):
    lines = ["## Attempts", "",
             "| Scenario | Provider | Requested model | Requested effort | Observed model | Observed effort "
             "| Child effort requested | Recommendation | Client execution | Task | USD | Seconds |",
             "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | ---: | ---: |"]
    for trial in trials:
        r = trial["summary"]
        lines.append(table_row([r["case"], r["provider"], r["requested_model"], r["requested_effort"],
                                r["effective_root_model"], r["effective_root_effort"], trial.get("requested_child_effort"),
                                r["recommendation"], r["execution"], r["task_status"], r["cost_usd"], r["seconds"]]))
    return lines + ["", "A dash marks an unavailable or inapplicable value. Model and effort describe the "
                    "starting session. USD includes the team when accounting is available. See `details.json` "
                    "for observed child models, criterion-level evidence and input fingerprints."]


def markdown_report(trials):
    if not isinstance(trials, list) or not trials:
        raise ValueError("Expected a nonempty array of trial details")
    rows = [trial["summary"] for trial in trials]
    sections = [["# Research evaluation"], batch_summary(rows), recommendation_comparison(trials),
                attempt_table(trials)]
    bases = sorted({r["price_basis"] for r in rows if r["price_basis"] and r["cost_usd"] is not None})
    if bases:
        sections.append(["## Recorded pricing bases", "", *["- " + basis for basis in bases]])
    return "\n\n".join("\n".join(section) for section in sections if section) + "\n"
