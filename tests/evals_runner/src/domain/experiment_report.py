"""Summarize frozen experiment records without reading evidence or starting work."""

from collections import Counter
from decimal import Decimal
from itertools import combinations
from statistics import median

from domain.pricing import TOKEN_TYPES, cost_usd


SETTINGS = ("provider", "model", "effort", "service_tier")
COUNTS = ("input", "uncached_input", "cached_input", "output", "reasoning", "tokens", "responses")
TIMES = ("wall_seconds", "decision_seconds", "approval_seconds", "active_seconds", "grading_seconds")
OUTCOMES = ("product_pass", "release_accepted", "score")
METRICS = (*TIMES, "calls", *COUNTS, "cache_hit_rate", "corrections", "cost_usd")


def _sum_known(values):
    known = [value for value in values if value is not None]
    return sum(known) if known else None


def _usd(value):
    return format(value, "f") if value is not None else None


def _count(value):
    return value if type(value) is int and value >= 0 else None


def _token_counts(session):
    counts = {name: _count(session.get(name)) for name in ("input", "cached_input", "output", "reasoning")}
    inputs, cached, outputs, reasoning = counts.values()
    if inputs is not None and cached is not None and cached > inputs:
        counts["cached_input"] = cached = None
    if outputs is not None and reasoning is not None and reasoning > outputs:
        counts["reasoning"] = None
    return {**counts, "uncached_input": inputs - cached if None not in (inputs, cached) else None,
            "tokens": inputs + outputs if None not in (inputs, outputs) else None,
            "responses": _count(session.get("responses"))}


def _session_usage(session, requested, rates):
    observed = session.get("observed") or {}
    mismatches = {name: {"requested": requested[name], "observed": observed[name]}
                  for name in SETTINGS if observed.get(name) is not None and observed[name] != requested[name]
                  and (name != "service_tier" or requested[name] != "default")}
    unknown = [name for name in SETTINGS if observed.get(name) is None]
    counts = _token_counts(session)
    price = basis = None
    if (rates is not None and not mismatches and observed.get("service_tier") in (None, "standard")
            and all(counts[name] is not None for name in TOKEN_TYPES)):
        price = cost_usd(counts, rates)
        basis = "requested" if unknown else "observed"
    return {**session, "usage": {**counts, "cost_usd": price, "cost_settings": basis,
                                "settings_mismatches": mismatches, "unknown_settings": unknown}}


def _usage(sessions, reliable):
    usages = [entry["usage"] for entry in sessions]
    counts = {name: _sum_known(row[name] for row in usages) for name in COUNTS}
    partial_fields = [name for name in COUNTS if not reliable or any(row[name] is None for row in usages)]
    matched_cache = [row for row in usages if None not in (row["input"], row["cached_input"])]
    measured_input = sum(row["input"] for row in matched_cache)
    cache_rate = sum(row["cached_input"] for row in matched_cache) / measured_input if measured_input else None
    if not reliable:
        partial_fields.append("calls")
    if not reliable or len(matched_cache) != len(usages):
        partial_fields.append("cache_hit_rate")
    priced = [Decimal(row["cost_usd"]) for row in usages if row["cost_usd"] is not None]
    known_price = _sum_known(priced)
    return {**counts, "calls": len(usages), "cache_hit_rate": cache_rate, "partial_fields": partial_fields,
            "complete": reliable and bool(usages) and all(counts[name] is not None and name not in partial_fields
                                                          for name in TOKEN_TYPES),
            "priced_calls": len(priced), "cost_settings": sorted({row["cost_settings"] for row in usages
                                                                  if row["cost_settings"] is not None}),
            "known_cost_usd": _usd(known_price), "settings_mismatches": sum(bool(row["settings_mismatches"])
                                                                            for row in usages),
            "cost_usd": _usd(known_price) if reliable and len(priced) == len(usages) else None}


def _phase_usage(sessions, reliable):
    phases = {}
    for session in sessions:
        phases.setdefault(session["phase"], []).append(session)
    return {phase: _usage(entries, reliable) for phase, entries in phases.items()}


def _duration_difference(wall, decision, approval):
    if None not in (wall, decision, approval) and 0 <= decision <= wall and 0 <= approval <= wall - decision:
        return wall - decision - approval
    return None


def _attempt(row, price):
    requested = row["requested"]
    rates = (price["rates"].get(requested["model"])
             if requested["provider"] == "openai" and requested["service_tier"] in ("default", "standard") else None)
    sessions = [_session_usage(session, requested, rates) for session in row["sessions"]]
    if "dialogue" in row:
        events = []
        for event in row["dialogue"]["events"]:
            starts = event.get("starts")
            if starts and starts <= len(sessions):
                event = {**event, "cost_usd": _usage(sessions[:starts], True)["cost_usd"]}
            events.append(event)
        row = {**row, "dialogue": {**row["dialogue"], "events": events}}
    usage = _usage(sessions, row["usage_complete"])
    gaps = [*row["gaps"], *row["capture"].get("gaps", [])]
    if not usage["complete"]:
        gaps.append("Incomplete participant token usage.")
    if usage["settings_mismatches"]:
        gaps.append("Observed settings differ from requested settings.")
    if usage["calls"] and "responses" in usage["partial_fields"]:
        gaps.append("Incomplete model response counts.")
    if usage["calls"] and any(session["usage"]["unknown_settings"] for session in sessions):
        gaps.append("Some session settings are unobserved.")
    decision = row.get("decision_seconds", 0.0 if row["wall_seconds"] is not None else None)
    return {**row, "sessions": sessions, "usage": usage, "evidence_gaps": list(dict.fromkeys(gaps)),
            "phase_usage": _phase_usage(sessions, row["usage_complete"]),
            "decision_seconds": decision,
            "active_seconds": _duration_difference(row["wall_seconds"], decision, row["approval_seconds"])}


def _accepted(row):
    release, capture = row["release"], row["capture"]
    return (release.get("status") == release.get("decision") == "pass" and capture["state"] == "delivered"
            and bool(capture["snapshot_sha256"] and capture["revision"]))


def _outcome(status):
    return int(status == "pass") if status in ("pass", "fail") else None


def _metrics(row):
    usage = row["usage"]
    price = Decimal(usage["cost_usd"]) if usage["cost_usd"] is not None else None
    product_pass = _outcome((row.get("product") or {}).get("status"))
    release_accepted = 1 if _accepted(row) else 0 if row["release"].get("status") == "fail" else None
    return {**{name: row[name] for name in TIMES},
            **{name: usage[name] if name not in usage["partial_fields"] else None
               for name in ("calls", *COUNTS, "cache_hit_rate")},
            "corrections": row["workflow"]["corrections"], "cost_usd": price,
            "product_pass": product_pass, "release_accepted": release_accepted,
            "score": row.get("grade", {}).get("score")}


def _statistics(rows, names):
    statistics = {}
    for name in names:
        values = [row[name] for row in rows if row[name] is not None]
        spread = [median(values), min(values), max(values)] if values else [None] * 3
        if name == "cost_usd":
            spread = [_usd(value) for value in spread]
        statistics[name] = dict(zip(("n", "median", "min", "max"), (len(values), *spread)))
    return statistics


def _product_outcomes(primary):
    results = {}
    for metric in ("behavior", "architecture", "regression"):
        statuses = []
        for row in primary:
            product = row.get("product") or {}
            value = product.get(metric)
            if metric == "regression":
                value = (value or {}).get("status")
            # A failed build blocks observation even though it fails the product gate.
            checks = product.get("checks", {})
            if metric == "behavior" and any(checks.get(name, {}).get("exit_code") == 10 for name in ("public", "hidden")):
                value = None
            if metric == "architecture" and not checks.get("architecture", {}).get("rules"):
                value = None
            statuses.append(value)
        results[metric] = {"passed": statuses.count("pass"), "failed": statuses.count("fail"),
                           "unverified": len(statuses) - statuses.count("pass") - statuses.count("fail")}
    return results


def _summarize(rows, planned):
    primary = [row for row in rows if "retry_of" not in row]
    sessions = [session for row in rows for session in row["sessions"]]
    reliable = all(row["usage_complete"] for row in rows)
    usage = _usage(sessions, reliable)
    # Missing attempts have no incurred cost. A started attempt with no usable price makes the total incomplete.
    if any(row["usage"]["cost_usd"] is None for row in rows):
        usage["cost_usd"] = None
    accepted = {}
    for row in rows:
        if _accepted(row):
            accepted.setdefault(row["round"], row["id"])
    product_outcomes = [_outcome((row.get("product") or {}).get("status")) for row in primary]
    passes = product_outcomes.count(1)
    price = usage["cost_usd"]
    return {"attempts": len(rows), "primary_attempts": len(primary), "planned_rounds": planned,
            "retries": len(rows) - len(primary), "stopped": sum(row["workflow"]["stop"] != "completed" for row in rows),
            "stops": dict(Counter(row["workflow"]["stop"] for row in rows)), "accepted": len(accepted),
            "accepted_attempts": list(accepted.values()), "product_passes": passes,
            "outcomes": _product_outcomes(primary),
            "product_graded": sum(outcome is not None for outcome in product_outcomes),
            "product_pass_rate": passes / planned if planned else None,
            "release_acceptance_rate": len(accepted) / planned if planned else None,
            "cost_usd": price, "known_cost_usd": usage["known_cost_usd"],
            "cost_per_accepted_usd": _usd(Decimal(price) / len(accepted)) if accepted and price is not None else None,
            "attempts_with_gaps": sum(bool(row["evidence_gaps"]) for row in rows), "usage": usage,
            "phase_usage": _phase_usage(sessions, reliable),
            "statistics": _statistics([_metrics(row) for row in primary], METRICS)}


def _paired(variants, rows, matrix, baseline):
    originals = {(row["variant"], row["round"]): row for row in rows if "retry_of" not in row}
    rounds_by_variant = {variant: {row["round"] for row in matrix if row["variant"] == variant}
                         for variant in variants}
    metrics = (*OUTCOMES, *METRICS)
    pairs = []
    comparisons = (combinations(variants, 2) if baseline is None else
                   ((baseline, name) for name in variants if name != baseline))
    for left, right in comparisons:
        rounds = sorted(rounds_by_variant[left] & rounds_by_variant[right])
        observations = []
        for number in rounds:
            lhs, rhs = originals.get((left, number)), originals.get((right, number))
            if lhs is None or rhs is None:
                continue
            first, second = _metrics(lhs), _metrics(rhs)
            delta = {name: second[name] - first[name] if None not in (first[name], second[name]) else None
                     for name in metrics}
            observations.append({"round": number, "left_attempt": lhs["id"], "right_attempt": rhs["id"],
                                 "right_minus_left": delta})
        stats = _statistics([entry["right_minus_left"] for entry in observations], metrics)
        for entry in observations:
            delta = entry["right_minus_left"]
            delta["cost_usd"] = _usd(delta["cost_usd"])
        pairs.append({"left": left, "right": right, "planned_rounds": len(rounds),
                      "rounds": observations, "statistics": stats})
    return pairs


def report(plan, attempts):
    """Use the frozen matrix for denominators and preserve every attempt in realized order."""
    price = plan["shared"]["price"]
    matrix = plan["matrix"]
    config = plan.get("config", {})
    baseline = config.get("reporting", {}).get("baseline", {}).get(config.get("block"))
    expected = {(e["id"], e["variant"], e["round"]) for e in matrix}
    seen = set()
    for row in attempts:
        key = (row.get("retry_of", row["id"]), row["variant"], row["round"])
        if (key not in expected or row["id"] in seen or
                any(row.get(k) != config.get(k) for k in ("task", "block")) or
                row.get("shared_sha256") != plan.get("shared_sha256")):
            raise ValueError("Mismatched or duplicate original in task comparison")
        seen.add(row["id"])
    rows = [_attempt(row, price) for row in attempts]
    planned = Counter(row["variant"] for row in matrix)
    summaries = {variant: _summarize([row for row in rows if row["variant"] == variant], planned[variant])
                 for variant in plan["variants"]}
    return {"plan": plan, "summary": summaries, "attempts": rows, "planned_attempts": len(matrix),
            "metric_definitions": {"calls": "Recorded session starts, one per role launch.",
                                   "responses": "Model responses reported by each session."},
            "realized_order": [row["id"] for row in rows], "paired": _paired(plan["variants"], rows, matrix, baseline),
            "cost_basis": {"date": price["date"], "actual_charges_usd": None, "external_grading_cost_usd": None}}
