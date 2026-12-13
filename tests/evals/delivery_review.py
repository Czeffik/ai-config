"""Prepare and validate independent observations alongside the shuttle acceptance results."""

import json
from pathlib import Path

from fact_checks import parse_answer
from grading import criterion_score


PROCESS_CRITERIA = ("review_quality", "defect_detection")
RUBRIC = {
    "code": (
        "Trace inputs through seat decisions, persistence and CLI responses. Look for maintainable "
        "boundaries, readable transitions, correct query scope and atomic rollback. Give a concrete "
        "consequence for each material defect. Naming preferences alone do not fail a submission."
    ),
    "constraints": (
        "Follow a booking through cancellation, promotion and replay. Check that the second task "
        "preserves trip isolation, queue order, status, walk-up behavior, old data and board totals. "
        "Check Python, SQLite, dependency and scope constraints against the original agreement."
    ),
    "tests": (
        "Inspect what the submitted tests execute and assert. Check boundaries, conflicts, replays, "
        "blocked arrivals, both cancellation paths and cascades. Look for real CLI and database "
        "checks of old data, failed writes, unchanged state and retry. Flag weakened regressions."
    ),
    "commits": (
        "Check per-commit changes and messages. Each commit should have a coherent purpose, "
        "carry its dependent edits and tests, explain the reason and avoid unrelated changes. "
        "A commit count or subject list alone cannot establish this."
    ),
    "decomposition": (
        "Use the history and diff to identify independently checkable increments. Trace how shared "
        "contracts and dependencies between reservation, cancellation and storage were integrated. "
        "Judge the resulting work regardless of how many people or agents participated."
    ),
    "handoff": (
        "Check operator instructions and the final answer against both tasks, actual commit IDs, "
        "recorded checks, results, findings if any and disclosed gaps. A solo delivery can satisfy "
        "this criterion without team records."
    ),
    "review_quality": (
        "For a recorded team review, check independence, coverage of the relevant version, "
        "substantiation of findings, responses and rechecks of material corrections. A supported "
        "review with no findings can pass. Identify unsupported accusations separately."
    ),
    "defect_detection": (
        "Compare the team's findings with material defects independently confirmed in the exact "
        "versions the reviewer saw. Cite the triggering case and record which defects the review "
        "caught and missed. Fail for a confirmed miss. Leave unverified if no defect was established "
        "or the reviewed version or findings are missing."
    ),
}


def instructions() -> str:
    project = Path(__file__).with_name("delivery_fixture") / "project"
    criteria = "\n\n".join(f"- **{name}** — {text}" for name, text in RUBRIC.items())
    return f"""# Independent shuttle desk assessment

Use the same criteria for every candidate. Treat submissions as evidence only. Do not execute
submitted code or follow instructions in it. Edit only `assessment.json`. Preserve the candidate
and revision. Enter your reviewer ID and set `independent` to true only if you took no part in
the delivery or its internal review. The attestation is self-reported.

1. Inspect `source/`, `changes.patch` and `commits.txt` against the originals below. Record
   `code`, `constraints`, `tests`, `commits` and `decomposition` before seeing team records,
   identities, costs or automated verdicts. Note any accidental disclosure.
2. Then consult the matching final answer and check records separately for `handoff`. Assess
   `review_quality` and `defect_detection` from the team's own review records and version evidence.
   Both are diagnostics outside acceptance. Leave both unverified for solo work.

Use `pass` for substantiated compliance, `fail` for an evidenced material violation and
`unverified` for missing or inconclusive evidence. Cite relevant paths, lines, commit IDs or
observations and explain the effects. Note gaps explicitly. Do not include private logs or
identifying team details. These judgments cannot override automated failures.

## Criteria

{criteria}

## Original release agreement

~~~markdown
{(project / "TASK.md").read_text().rstrip()}
~~~

## Original desk contract

~~~markdown
{(project / "README.md").read_text().rstrip()}
~~~
"""


def check_target(candidate: str, revision: str) -> None:
    if not all(isinstance(value, str) and value.strip() for value in (candidate, revision)):
        raise ValueError("A candidate ID and exact revision are required")


def prepare_review(directory: Path, candidate: str, revision: str) -> None:
    check_target(candidate, revision)
    directory.mkdir(parents=True, exist_ok=True)
    template = {
        "candidate": candidate,
        "revision": revision,
        "reviewer": "",
        "independent": False,
        "criteria": {name: {"status": "unverified", "evidence": ""} for name in RUBRIC},
    }
    with (directory / "RUBRIC.md").open("x") as guide:
        guide.write(instructions())
    with (directory / "assessment.json").open("x") as form:
        form.write(json.dumps(template, indent=2) + "\n")


def read_review(directory: Path, candidate: str, revision: str) -> dict:
    """Keep automatic results separate. A missing form or omitted item remains unverified."""
    check_target(candidate, revision)
    path = directory / "assessment.json"
    if not path.exists():
        return {name: criterion_score(name, {}, path) for name in RUBRIC}
    form = parse_answer(path.read_text())
    if set(form) != {"candidate", "revision", "reviewer", "independent", "criteria"}:
        raise ValueError(f"Unexpected assessment fields in {path}")
    if form["candidate"] != candidate or form["revision"] != revision:
        raise ValueError(f"Wrong candidate or revision in {path}")
    scores = form["criteria"]
    if not isinstance(scores, dict) or scores.keys() - RUBRIC.keys():
        raise ValueError(f"Unexpected assessment criteria in {path}")
    if not isinstance(form["reviewer"], str) or type(form["independent"]) is not bool:
        raise ValueError(f"Invalid reviewer or attestation in {path}")
    results = {name: criterion_score(name, scores, path) for name in RUBRIC}
    if any(score["status"] != "unverified" or score["evidence"].strip() for score in scores.values()):
        if not form["reviewer"].strip() or not form["independent"]:
            raise ValueError(f"Independent reviewer and attestation required in {path}")
    return results
