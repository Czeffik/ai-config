"""Compare matched conditions and publish the latest complete evaluation."""

import json


from domain.trends import CONDITIONS, HISTORY, history_points, suite_means


def row(*values):
    def cell(value):
        return "—" if value is None else " ".join(str(value).splitlines()).replace("|", "\\|")
    return "| " + " | ".join(map(cell, values)) + " |"


def comparisons(averages, points):
    protocol = points[-1]["protocol"]
    prior = next((p["scores"] for p in reversed(points[:-1]) if p["protocol"] == protocol), {})
    lines = ["## Matched scores", "",
             "| Suite | Plain | Rules | Rules + skill | Rules gain | Skill gain | Previous | Change |",
             "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"]
    for suite, scores in averages.items():
        plain, rules, skill = scores["plain"], scores["rules"], scores.get("skill")
        full = scores.get("skill", rules)
        lines.append(row(suite, f"{plain:.1f}", f"{rules:.1f}", None if skill is None else f"{skill:.1f}",
                         f"{rules - plain:+.1f}", None if skill is None else f"{skill - rules:+.1f}",
                         f"{prior[suite]:.1f}" if suite in prior else None,
                         f"{full - prior[suite]:+.1f}" if suite in prior else None))
    lines += ["", "Each case counts equally. Rules gain compares rules with plain Codex. "
              "Skill gain compares rules plus the skill with rules alone. Differences are points out of 100.",
              "", "## Trend", "",
              "Previous and change use the last matching protocol. The trend shows up to six runs, "
              "oldest first, with rules plus each skill and rules alone for the rules suite.", ""]
    if len(points) > 1 and points[-2]["protocol"] != protocol:
        lines += ["**Protocol changed.** Scores across protocols are not directly comparable.", ""]
    if not prior:
        lines += ["Baseline for this protocol. No comparable earlier result is available.", ""]
    suites = sorted({suite for p in points for suite in p["scores"]})
    lines += [row("UTC", "Revision", "Protocol", *suites), row("---", "---", "---", *(["---:"] * len(suites)))]
    for point in points:
        lines.append(row(point["utc"], point["revision"][:10], point["protocol"][:10],
                         *(f"{point['scores'][s]:.1f}" if s in point["scores"] else None for s in suites)))
    return lines


def attempts_table(attempts):
    lines = ["## Individual attempts", "",
             "Passing requires at least 80 points and every critical check. "
             "Misses show the check weight in points. Skill reads reflect observed activity. "
             "Tokens are CLI-reported input plus output. A dash means unavailable or inapplicable.", "",
             "| Suite / case | Condition | Score | Verdict | Skill read | Seconds | Tokens | Missed checks |",
             "| --- | --- | ---: | --- | --- | ---: | ---: | --- |"]
    for attempt in attempts:
        misses = [f"{c['name']} ({c['weight']}{', critical' if c['critical'] else ''})"
                  for c in attempt["checks"] if c["status"] == "fail"]
        read = {True: "yes", False: "no", None: "unknown"}[attempt["loaded"]]
        lines.append(row(f"{attempt['suite']} / {attempt['case']}", CONDITIONS[attempt["condition"]],
                         attempt["score"] if attempt["status"] in ("pass", "fail") else None, attempt["status"],
                         read if attempt["condition"] == "skill" else None, f"{attempt['seconds']:.1f}",
                         attempt["tokens"], ", ".join(misses) or None))
    return lines


def render(batch, previous=""):
    """Preview incomplete batches without adding scores to the history."""
    attempts = batch["attempts"]
    averages = suite_means(attempts)
    effort = batch["effort"]
    if effort is None:
        observed = batch.get("observed_effort")
        effort = f"client default (observed {observed})" if observed is not None else "client default"
    lines = ["# Skill and rule evaluation", "",
             f"{batch['utc']} · {batch['client']} · {batch['model']} · {effort} effort · "
             f"{len(attempts)} attempts", ""]
    if averages is None:
        lines += ["**Incomplete batch.** Suite scores and trends are unavailable.", "", *attempts_table(attempts)]
        return "\n".join(lines) + "\n"
    points = history_points(previous, batch, averages)
    lines += comparisons(averages, points) + [""] + attempts_table(attempts)
    lines += ["", "<details>", "<summary>Measurement inputs</summary>", "",
              f"Batch `{batch['id']}` · Revision `{batch['revision']}`", "",
              f"Protocol SHA-256 `{batch['protocol']}`", "",
              "| Suite / case | Condition | Input SHA-256 |", "| --- | --- | --- |"]
    for attempt in attempts:
        lines.append(row(f"{attempt['suite']} / {attempt['case']}", CONDITIONS[attempt["condition"]],
                         f"`{attempt['input_sha256']}`"))
    lines += ["", "</details>", "", HISTORY + json.dumps(points, separators=(",", ":")) + " -->"]
    return "\n".join(lines) + "\n"
