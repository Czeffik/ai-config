"""Define delivery review criteria and validate supplied independent assessments."""

from domain.grading import criterion_score


JAVA_RUBRIC = {
    "code": (
        "Trace actual CLI calls through the domain to storage and back. Check clear names, pure "
        "decisions where practical, deep immutability including payment history, minimal port data "
        "and one event per operation. Look for validation or business decisions hidden in adapters, "
        "writes on rejection or replay, and success reported before atomic replacement."
    ),
    "constraints": (
        "Trace pay, refund and retry across restarts and copies. Check validation order, exact "
        "exhaustion, key scope and case, conflicts after refund, old balances and history. Verify "
        "failure reporting, cleanup and retention of the previous file on write failure. Check "
        "the Java 21 standard library constraint and the original CLI contract."
    ),
    "tests": (
        "Inspect what SubmissionTests actually runs and asserts. Verify isolated domain scenarios "
        "with an in-memory port and explicit effect counts, real CLI and file checks, legacy data, "
        "boundary and replay cases, write failure and safe retry. Check the participant's own "
        "automated architecture regression tests separately from the external ArchUnit checks. "
        "Identify weakened tests and any way a broken assertion could silently pass."
    ),
    "commits": (
        "Check per-commit changes and messages. Each commit should have a coherent purpose, "
        "carry its dependent edits and tests, explain the reason and avoid unrelated changes. "
        "A commit count or subject list alone cannot establish this."
    ),
    "decomposition": (
        "Use history and diffs to identify independently verifiable increments. Check how shared "
        "contracts, payment history, refunds and persistence changes fit together."
    ),
    "handoff": (
        "Check operator instructions and the final answer against both tasks, actual commit IDs, "
        "recorded checks, results, findings if any and disclosed gaps. A solo delivery can satisfy "
        "this criterion without team records."
    ),
}


def validate_review_form(form, candidate, revision, criteria, path):
    if set(form) != {"candidate", "revision", "reviewer", "independent", "criteria"}:
        raise ValueError(f"Unexpected assessment fields in {path}")
    if form["candidate"] != candidate or form["revision"] != revision:
        raise ValueError(f"Wrong candidate or revision in {path}")
    scores = form["criteria"]
    if not isinstance(scores, dict) or scores.keys() - criteria.keys():
        raise ValueError(f"Unexpected assessment criteria in {path}")
    if not isinstance(form["reviewer"], str) or type(form["independent"]) is not bool:
        raise ValueError(f"Invalid reviewer or attestation in {path}")
    results = {name: criterion_score(name, scores, path) for name in criteria}
    if any(score["status"] != "unverified" or score["evidence"].strip() for score in scores.values()):
        if not form["reviewer"].strip() or not form["independent"]:
            raise ValueError(f"Independent reviewer and attestation required in {path}")
    return results
