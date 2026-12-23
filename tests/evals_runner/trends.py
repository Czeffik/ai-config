"""Compare matched conditions and publish the latest complete evaluation."""

from collections import defaultdict
from datetime import datetime
import json
from pathlib import Path
from statistics import mean
from tempfile import TemporaryDirectory


CONDITIONS = {"plain": "Plain", "rules": "Rules", "skill": "Rules + skill"}
HISTORY = "<!-- evaluation-history "


def row(*values):
    def cell(value):
        return "—" if value is None else " ".join(str(value).splitlines()).replace("|", "\\|")
    return "| " + " | ".join(map(cell, values)) + " |"


def suite_means(attempts):
    """Keep the same cases in every denominator, including failed answers."""
    suites = defaultdict(dict)
    for attempt in attempts:
        suite = attempt["suite"]
        key = (attempt["case"], attempt["condition"])
        if key in suites[suite]:
            raise ValueError(f"Duplicate observation for {suite} {key}")
        score = attempt["score"]
        if (attempt["status"] not in ("pass", "fail") or type(score) is not int or not 0 <= score <= 100
                or any(c["status"] not in ("pass", "fail") for c in attempt["checks"])):
            return None
        suites[suite][key] = score

    averages = {}
    for suite, observations in sorted(suites.items()):
        cases = {case for case, _ in observations}
        conditions = ("plain", "rules") if suite == "rules" else tuple(CONDITIONS)
        if observations.keys() != {(case, condition) for case in cases for condition in conditions}:
            return None
        averages[suite] = {arm: mean(observations[case, arm] for case in cases) for arm in conditions}
    return averages or None


def history_points(previous, batch, averages):
    retained = []
    if previous:
        metadata = previous.splitlines()[-1]
        if not metadata.startswith(HISTORY) or not metadata.endswith(" -->"):
            raise ValueError("Missing trend data in the previous evaluation")
        retained = json.loads(metadata[len(HISTORY):-4])
        if not retained:
            raise ValueError("Empty evaluation history")
    point = {name: batch[name] for name in ("id", "utc", "revision", "protocol")}
    point["scores"] = {suite: scores.get("skill", scores["rules"]) for suite, scores in averages.items()}
    if retained and point == retained[-1]:
        return retained
    if any(old["id"] == point["id"] for old in retained):
        raise ValueError("This batch ID is already in the trend")
    if retained and datetime.fromisoformat(point["utc"]) < datetime.fromisoformat(retained[-1]["utc"]):
        raise ValueError("Cannot replace the latest evaluation with an older run")
    return retained[-5:] + [point]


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


def publish(path, batch):
    """Replace the report only after the complete Markdown has been written."""
    path = Path(path)
    if suite_means(batch["attempts"]) is None:
        raise ValueError("Cannot publish an incomplete evaluation")
    content = render(batch, path.read_text() if path.exists() else "")
    with TemporaryDirectory(dir=path.parent) as directory:
        temporary = Path(directory) / path.name
        temporary.write_text(content)
        temporary.replace(path)
