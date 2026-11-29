"""Render the recorded outcomes and costs in a matrix details.json snapshot."""

from decimal import Decimal


def table_row(values):
    def cell(value):
        if value is None:
            return "—"
        return " ".join(str(value).splitlines()).replace("|", "\\|")

    return "| " + " | ".join(cell(value) for value in values) + " |"


def markdown_report(trials):
    if not isinstance(trials, list) or not trials:
        raise ValueError("Expected a nonempty array of trial details")
    rows = [trial["summary"] for trial in trials]
    costs = [Decimal(str(r["cost_usd"])) for r in rows if r["cost_usd"] is not None]
    total = sum(costs) if len(costs) == len(rows) else None
    passes = sum(r["task_status"] == "pass" for r in rows)
    lines = ["# Research evaluation", "",
             f"Recorded attempts total {len(rows)}. Client errors total {sum(r['execution'] != 'completed' for r in rows)}.", "",
             "| Total USD | USD per passed task |", "| ---: | ---: |",
             table_row([format(total, "f") if total is not None else None,
                        format(total / passes, ".8f") if total is not None and passes else None]), "",
             "Total USD requires a price for every attempt. USD per passed task divides this total by the number "
             "of passes and includes spending on failed and unverified attempts.", "",
             "| Task outcome | Attempts | Priced attempts | Known USD | Total attempt seconds |",
             "| --- | ---: | ---: | ---: | ---: |"]
    for status in ("pass", "fail", "unverified"):
        matching = [r for r in rows if r["task_status"] == status]
        priced = [Decimal(str(r["cost_usd"])) for r in matching if r["cost_usd"] is not None]
        seconds = sum((Decimal(str(r["seconds"])) for r in matching), Decimal(0))
        lines.append(table_row([status, len(matching), len(priced), format(sum(priced), "f") if priced else None,
                                format(seconds, "f")]))
    lines.extend(["", "Known USD sums priced attempts only. An unverified task lacks a complete assessment. "
                  "Elapsed time is summed per attempt, including failed attempts.", "", "## Attempts", "",
                  "| Scenario | Provider | Requested model | Requested effort | Observed model | Observed effort "
                  "| Child effort requested | Recommendation | Client execution | Task | USD | Seconds |",
                  "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | ---: | ---: |"])
    for trial in trials:
        r = trial["summary"]
        lines.append(table_row([r["case"], r["provider"], r["requested_model"], r["requested_effort"],
                                r["effective_root_model"], r["effective_root_effort"], trial.get("requested_child_effort"),
                                r["recommendation"], r["execution"], r["task_status"], r["cost_usd"], r["seconds"]]))
    lines.extend(["", "A dash marks an unavailable or inapplicable value. The model and effort columns describe the "
                  "starting session. USD covers the team when accounting is available. See `details.json` for "
                  "observed child models, criterion-level evidence and input fingerprints."])
    bases = sorted({r["price_basis"] for r in rows if r["price_basis"] and r["cost_usd"] is not None})
    if bases:
        lines.extend(["", "## Recorded pricing bases", "", *["- " + basis for basis in bases]])
    return "\n".join(lines) + "\n"
