"""Display the current batch without mutating published measurements."""

from domain.trends import CONDITIONS, suite_means


def row(*values):
    def cell(value):
        return "—" if value is None else " ".join(str(value).splitlines()).replace("|", "\\|")
    return "| " + " | ".join(map(cell, values)) + " |"


def comparisons(averages):
    lines = ["## Matched scores", "",
             "| Suite | Plain | Rules | Rules + skill | Rules gain | Skill gain |",
             "| --- | ---: | ---: | ---: | ---: | ---: |"]
    for suite, scores in averages.items():
        plain, rules, skill = scores["plain"], scores["rules"], scores.get("skill")
        lines.append(row(suite, f"{plain:.1f}", f"{rules:.1f}", None if skill is None else f"{skill:.1f}",
                         f"{rules - plain:+.1f}", None if skill is None else f"{skill - rules:+.1f}"))
    return lines + ["", "Each case counts equally. Rules gain compares rules with plain Codex. "
                    "Skill gain compares rules plus the skill with rules alone. Differences are points out of 100."]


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


def render(batch):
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
        lines += ["**Incomplete batch.** Suite scores are unavailable.", "", *attempts_table(attempts)]
        return "\n".join(lines) + "\n"
    lines += comparisons(averages) + [""] + attempts_table(attempts)
    lines += ["", "<details>", "<summary>Measurement inputs</summary>", "",
              f"Batch `{batch['id']}` · Revision `{batch['revision']}`", "",
              f"Protocol SHA-256 `{batch['protocol']}`", "",
              "| Suite / case | Condition | Input SHA-256 |", "| --- | --- | --- |"]
    for attempt in attempts:
        lines.append(row(f"{attempt['suite']} / {attempt['case']}", CONDITIONS[attempt["condition"]],
                         f"`{attempt['input_sha256']}`"))
    lines += ["", "</details>"]
    return "\n".join(lines) + "\n"
