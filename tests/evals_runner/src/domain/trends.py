"""Score only complete matched comparisons."""

from collections import defaultdict
from statistics import mean


CONDITIONS = {"plain": "Plain", "rules": "Rules", "skill": "Rules + skill"}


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
