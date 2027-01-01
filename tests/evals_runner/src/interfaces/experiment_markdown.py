"""Render a private comparison report from the same data exported to JSON."""

from html import escape
import re

from domain.experiment_report import COUNTS, SETTINGS, TIMES


UNAVAILABLE = "unavailable"
LABELS = {
    "wall_seconds": "Wall (s)", "decision_seconds": "Decision wait (s)", "approval_seconds": "Approval wait (s)",
    "active_seconds": "Active (s)",
    "grading_seconds": "External grading (s)", "calls": "Session starts", "responses": "Model calls (responses)",
    "input": "Input", "uncached_input": "Uncached input", "cached_input": "Cached input",
    "output": "Output", "reasoning": "Reasoning", "tokens": "Total tokens", "cache_hit_rate": "Cache hit rate",
    "corrections": "Corrections", "cost_usd": "API-equivalent USD", "product_pass": "Product pass",
    "release_accepted": "Release accepted",
}
PAIR_METRICS = ("product_pass", "release_accepted", "wall_seconds", "active_seconds",
                "calls", "responses", "tokens", "cost_usd")


def _text(value):
    if value is None:
        return UNAVAILABLE
    return re.sub(r"([\\|`*_\[\]])", r"\\\1", escape(" ".join(str(value).split()), quote=False))


def _table(headers, rows):
    return ["| " + " | ".join(_text(cell) for cell in row) + " |"
            for row in (headers, ["---"] * len(headers), *rows)]


def _number(value):
    if value is None:
        return UNAVAILABLE
    return f"{value:,.3f}".rstrip("0").rstrip(".") if isinstance(value, float) else f"{value:,}"


def _format(name, value):
    if value is None:
        return UNAVAILABLE
    if name == "cost_usd":
        value = str(value)
        return f"-${value[1:]}" if value.startswith("-") else f"${value}"
    if name == "cache_hit_rate":
        return f"{value:.1%}"
    return _number(value)


def _suffixed(value, suffix):
    return f"{value} ({suffix})" if value != UNAVAILABLE and suffix else value


def _measure(usage, name):
    return _suffixed(_format(name, usage[name]), "partial" if name in usage.get("partial_fields", []) else None)


def _cost(usage):
    if usage["cost_usd"] is None:
        return _suffixed(_format("cost_usd", usage.get("known_cost_usd")), "partial")
    return _suffixed(_format("cost_usd", usage["cost_usd"]),
                     "requested settings" if "requested" in usage["cost_settings"] else None)


def _stat(name, stats):
    count = stats["n"]
    if not count:
        return "unavailable (n=0)"
    midpoint, low, high = (_format(name, stats[key]) for key in ("median", "min", "max"))
    return f"{midpoint} [{low}, {high}] (n={count})"


def _rate(count, total):
    return f"{count}/{total} ({count / total:.1%})" if total else UNAVAILABLE


def _settings(settings):
    return " / ".join(settings.get(name) or "unobserved" for name in SETTINGS)


def _phase_measurements(phase, usage):
    return phase, _measure(usage, "calls"), _measure(usage, "cached_input"), _cost(usage)


def _summary(summaries):
    lines = ["## Variant summary", ""]
    lines += _table(("Variant", "Rounds started / planned", "Product graded / planned", "Product pass",
                     "Release accepted", "Stops", "Retries", LABELS["calls"], LABELS["responses"],
                     "API-equivalent USD", "USD per acceptance"),
                    [(name, f"{row['primary_attempts']}/{row['planned_rounds']}",
                      f"{row['product_graded']}/{row['planned_rounds']}",
                      _rate(row["product_passes"], row["planned_rounds"]),
                      _rate(row["accepted"], row["planned_rounds"]), row["stopped"], row["retries"],
                      _measure(row["usage"], "calls"), _measure(row["usage"], "responses"), _cost(row["usage"]),
                      _suffixed(_format("cost_usd", row["cost_per_accepted_usd"]),
                                "requested settings" if "requested" in row["usage"]["cost_settings"] else None))
                     for name, row in summaries.items()])
    lines += ["", "Rates use all planned matched rounds. Product grades use original attempts. Each round can earn one "
              "release acceptance across its original attempt and retries. Cost per acceptance includes all attempts.",
              "Session starts count role launches. Model calls use the response counts reported by sessions.",
              "", "### Independent outcomes on original attempts", "",
              "Cells show passed / failed / unavailable, including attempts without a patch. "
              "Structural checks measure code organization. They do not measure human maintenance time.", ""]
    lines += _table(("Variant", "Business behavior", "Code organization", "Replay coverage"),
                    [(name, *(" / ".join(str(row["outcomes"][metric][key])
                                         for key in ("passed", "failed", "unverified"))
                              for metric in ("behavior", "architecture", "regression")))
                     for name, row in summaries.items()])
    lines += ["", "### Usage across all recorded attempts", ""]
    usage_metrics = tuple(key for key in (*COUNTS, "cache_hit_rate") if key != "responses")
    lines += _table(("Variant", *(LABELS[key] for key in usage_metrics), "Evidence gaps¹"),
                    [(name, *(_measure(row["usage"], key) for key in usage_metrics), row["attempts_with_gaps"])
                     for name, row in summaries.items()])
    lines += ["", "¹ Number of attempts with evidence gaps. Partial counts and prices cover available receipts. "
              "Cache hit rate is summed cached input divided by summed input over receipts with both counts. "
              "Input includes cached input. Output includes reasoning."]
    phases = [(name, *_phase_measurements(phase, usage)) for name, row in summaries.items()
              for phase, usage in row.get("phase_usage", {}).items()]
    if phases:
        lines += ["", "### Usage by phase across all recorded attempts", "",
                  *_table(("Variant", "Phase", LABELS["calls"], LABELS["cached_input"], LABELS["cost_usd"]), phases)]
    lines += ["", "### Original attempts by variant", "", "Values show median [minimum, maximum] and sample count.", ""]
    metric_names = next(iter(summaries.values()))["statistics"] if summaries else ()
    lines += _table(("Measure", *summaries),
                    [(LABELS[key], *(_stat(key, row["statistics"][key]) for row in summaries.values()))
                     for key in metric_names])
    return lines


def _pairs(paired):
    lines = ["## Matched original attempts", ""]
    if not paired:
        return [*lines, "At least two variants are required for matched differences."]
    lines += ["Values show the second variant minus the first by round, summarized as median [minimum, maximum] "
              "with a sample count for each metric. Product and release differences use observed pass = 1 or fail = 0. "
              "Each difference requires both reported values. Price differences may use requested settings "
              "when actual settings are unobserved.", ""]
    lines += _table(("Second − first", "Pairs / planned", *(LABELS[key] for key in PAIR_METRICS)),
                    [(f"{pair['right']} − {pair['left']}", f"{len(pair['rounds'])}/{pair['planned_rounds']}",
                      *(_stat(key, pair["statistics"][key]) for key in PAIR_METRICS)) for pair in paired])
    return lines


def _suite(name, check):
    passed, total = check.get("passed"), check.get("total")
    return name, check.get("status"), f"{passed}/{total}" if None not in (passed, total) else None, check.get("exit_code")


def _product(product):
    if not product:
        return ["Product grade unavailable."]
    checks = product.get("checks", {})
    regression = product.get("regression", {})
    suites = [_suite(name, check) for name, check in checks.items()]
    for key, title in (("baseline", "Replay baseline"), ("refunded_replay", "Refunded replay control")):
        if key in regression:
            suites.append(_suite(title, regression[key]))
    lines = _table(("Grade", "Product behavior", "Architecture", "Regression coverage"),
                   [(product.get("status"), product.get("behavior"), product.get("architecture"), regression.get("status"))])
    if suites:
        lines += ["", *_table(("Suite", "Status", "Passed / total", "Exit code"), suites)]
    for suite, key, heading in (("hidden", "scenarios", "Business scenario"),
                                ("architecture", "rules", "Code organization rule")):
        details = checks.get(suite, {}).get(key, {})
        if details:
            lines += ["", *_table((heading, "Status"), details.items())]
    if "mutations" in regression.get("refunded_replay", {}):
        controls = [regression["baseline"], regression["refunded_replay"]]
        lines += ["", *_table(("Replay probe", "CLI calls", "Refunded replays", "Changed responses"),
                              [(label, row["invocations"], row["replays"], row["mutations"])
                               for label, row in zip(("Baseline", "Fault injected"), controls)])]
    if regression.get("skipped"):
        lines += ["", _text(regression["skipped"])]
    if proof := regression.get("write_failure"):
        observed = proof.get("observed", {})
        counts = [observed.get(key) for key in ("invocations", "denied", "retried", "replayed")]
        lines += ["", *_table(("Write coverage", "CLI calls", "Denied", "Retried", "Replayed"),
                              [(proof["status"], *counts)])]
        if proof.get("reason"):
            lines += ["", _text(proof["reason"])]
    return lines


def _release(release, workflow, capture):
    human_required = {True: "yes", False: "no"}.get(release.get("human_required"))
    lines = _table(("Final release", "Independent decision", "Human sign-off", "Human sign-off required",
                    "Handoff present", "Internal ready", "Clean checkout", "Candidate commits"),
                   [(release.get("status"), release.get("decision"), release.get("human"), human_required,
                     workflow["handoff_present"], workflow["internal_ready"], capture.get("clean"), capture.get("commits"))])
    gates = [("Release gate", key.replace("_", " "), value) for key, value in release.get("gates", {}).items()]
    judgments = [("Independent criterion", key.replace("_", " "), value)
                 for key, value in release.get("independent", {}).items()]
    if gates or judgments:
        lines += ["", *_table(("Evidence", "Criterion", "Status"), [*gates, *judgments])]
    return lines


def _sessions(sessions):
    if not sessions:
        return ["No session receipts available."]
    fields = (*COUNTS, "cost_usd")
    rows = []
    for session in sessions:
        usage = session["usage"]
        settings = _settings(session.get("observed") or {})
        mismatched = ", ".join(usage["settings_mismatches"])
        values = [_format(name, usage[name]) for name in COUNTS]
        estimate = _suffixed(_format("cost_usd", usage["cost_usd"]),
                             "requested settings" if usage["cost_settings"] == "requested" else None)
        rows.append((session["phase"], session["role"], session["session"], settings, mismatched or "—",
                     _number(session["seconds"]), *values, estimate, session["error"] or "—"))
    return _table(("Phase", "Role", "Session", "Observed settings", "Mismatched fields", "Session (s)",
                   *(LABELS[key] for key in fields), "Error"), rows)


def _attempt(row):
    capture = row["capture"]
    usage = row["usage"]
    lines = [f"### {_text(row['id'])} · {_text(row['variant'])}", "",
             f"Requested settings {_text(_settings(row['requested']))}.", ""]
    diagnosis = row["workflow"].get("diagnosis")
    if diagnosis and diagnosis["kind"] == "execution-call-budget":
        lines += [f"Execution call budget stopped step {_text(diagnosis['step'])} in {_text(diagnosis['phase'])}. "
                  f"Used {diagnosis['used']}/{diagnosis['limit']} calls, with {diagnosis['minimumRemaining']} "
                  f"mandatory calls remaining and a shortfall of {diagnosis['shortfall']}.", ""]
    elif diagnosis:
        lines += [f"Planning stop ({_text(diagnosis['kind'])}). {_text(diagnosis['reason'])}", ""]
    lines += _table(("Capture", "Candidate revision", "Snapshot SHA-256"),
                    [(capture["state"], capture["revision"], capture["snapshot_sha256"])])
    lines += ["", *_table(tuple(LABELS[key] for key in TIMES), [tuple(_number(row[key]) for key in TIMES)])]
    if row.get("dialogue"):
        lines += ["", *_table(("Planning event", "Reference", "Reviewer or approver", "Elapsed (s)", "Starts", "USD"),
                              [(event["state"], event["ref"], event.get("reviewer") or event.get("actor", "—"),
                                _number(event["elapsed_seconds"]), event.get("starts"), event.get("cost_usd"))
                               for event in row["dialogue"]["events"]])]
    measurements = ("calls", *COUNTS, "cache_hit_rate")
    lines += ["", *_table((*(LABELS[key] for key in measurements), "API-equivalent USD"),
                          [(*(_measure(usage, key) for key in measurements), _cost(usage))])]
    if row.get("phase_usage"):
        lines += ["", *_table(("Phase", LABELS["calls"], LABELS["cached_input"], LABELS["cost_usd"]),
                              [_phase_measurements(phase, entry) for phase, entry in row["phase_usage"].items()])]
    detail = row.get("detail_activity")
    if detail is not None:
        overlap = {True: "overlap observed", False: "no overlap observed", None: "no treatment observed"}
        lines += ["", f"Plan detailing used {_number(detail['calls'])} calls. {overlap[detail['overlap']].capitalize()}."]
    lines += ["", *_product(row.get("product")), "", *_release(row["release"], row["workflow"], capture),
              "", *_sessions(row["sessions"])]
    if row["evidence_gaps"]:
        lines += ["", "Evidence gaps", "", *(f"- {_text(gap)}" for gap in row["evidence_gaps"])]
    return lines


def render(report):
    """Render recorded order, known values and explicitly unavailable evidence."""
    plan, cost_basis = report["plan"], report["cost_basis"]
    mode = report.get("mode")
    lines = ["# Execution experiment", ""]
    if mode:
        note = " Offline session counters are synthetic." if mode == "offline" else ""
        lines += [f"Execution mode {_text(mode)}.{note}", ""]
    lines += [*_summary(report["summary"]), "",
             f"Case {_text(plan['shared']['case'])}. Frozen rubric {_text(plan['shared']['rubric']['version'])}. "
             f"Plan SHA-256 {_text(plan['plan_sha256'])}.", "",
             f"Comparison factor {_text(plan['factor'])}. {_text(plan['interpretation'])}", "",
             f"Participant API-equivalent estimates use the {_text(cost_basis['date'])} rate card. "
             f"Actual charges {_format('cost_usd', cost_basis['actual_charges_usd'])}. "
             f"External grading cost {_format('cost_usd', cost_basis['external_grading_cost_usd'])}."]
    lines += ["", *_pairs(report["paired"]), "", "## Attempts in realized order", "",
              f"Recorded {len(report['attempts'])} attempts. Planned {report['planned_attempts']} originals.", ""]
    lines += _table(("Attempt", "Round", "Variant", "Retry of", "Capture", "Stop", "Stage", "Corrections", "Product",
                     "Release"), [(row["id"], row["round"], row["variant"], row.get("retry_of", "—"),
                                     row["capture"]["state"], row["workflow"]["stop"], row["workflow"]["stage"],
                                     row["workflow"]["corrections"], (row.get("product") or {}).get("status"),
                                     row["release"].get("status")) for row in report["attempts"]])
    if report["attempts"]:
        lines += ["", "## Attempt evidence", "", "Session durations can overlap. Active time subtracts known decision and approval "
                  "wait from wall time. External grading time is reported separately. Settings are listed in provider, "
                  "model, effort and service tier order."]
    for row in report["attempts"]:
        lines += ["", *_attempt(row)]
    return "\n".join(lines) + "\n"
