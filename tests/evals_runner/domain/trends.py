"""Validate complete comparisons and maintain their matching history."""

from collections import defaultdict
from datetime import datetime
import json
from statistics import mean


CONDITIONS = {"plain": "Plain", "rules": "Rules", "skill": "Rules + skill"}
HISTORY = "<!-- evaluation-history "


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
