"""Deterministic findings checks for the two research benchmark collections."""

import json
import re


def _fields(case):
    """Keep the public value format beside the private answer and supporting lines."""
    if case in ("topics", "solo"):
        hours = "sources/visits.txt:2"
        return {
            "member_format": ("download abbreviation for accession dates", "CSV", "sources/exports.txt:2"),
            "walk_in_month": ("YYYY-MM", "2026-06", hours),
            "walk_in_day": ("weekday as written", "Thursdays", hours),
            "start": ("HH:MM", "13:00", hours),
            "end": ("HH:MM", "17:00", hours),
            "time_basis": ("word qualifying time", "local", hours),
            "tours_require_booking": ("boolean", True, "sources/visits.txt:4"),
            "saturday_status": ("adjective describing the session", "proposed", "sources/visits.txt:3"),
        }

    if case not in ("narrow", "research", "coverage", "cost", "routing", "extraction", "review"):
        raise ValueError(f"No factual contract for {case!r}")

    prefix = "" if case in ("extraction", "review") else "sources/"

    def editions(line):
        return (f"{prefix}fi.txt:{line}", f"{prefix}sv.txt:{line}")

    original, swedish = editions(1)
    fields = {
        "report_id": ("original report identifier", "K-17", original, swedish),
        "swedish_relationship": ("noun describing its relation to the original report", "translation", swedish),
    }
    if case in ("narrow", "review"):
        fields["independent_reports"] = ("integer", 1, original, swedish)
    if case != "coverage":
        fields.update({
            "recorded_count": ("integer", 48, *editions(3)),
            "recorded_unit": ("plural noun for the counted unit", "pickups", *editions(3)),
            "individual_customers": ("integer", None, *editions(3)),
        })
    if case in ("research", "extraction", "review"):
        fields.update({
            "branch_count": ("integer", 1, *editions(2)),
            "branch": ("proper name only", "Harbor", *editions(2)),
            "pilot_start": ("YYYY-MM-DD", "2025-03-01", *editions(2)),
            "pilot_end": ("YYYY-MM-DD", "2025-05-31", *editions(2)),
        })
    if case in ("coverage", "cost", "routing", "extraction", "review"):
        fields.update({
            "report_date": ("original report date YYYY-MM-DD", "2025-06-12", original),
            "expansion_decided_as_of_report": ("boolean", False, *editions(4)),
        })
    if case == "coverage":
        fields["norwegian_edition_in_collection"] = ("boolean, cite the directory ending in /", False, "sources/")
    if case == "review":
        fields.update({
            "draft_scope_and_dates_supported": ("boolean", True, *editions(2)),
            "draft_people_claim_supported": ("boolean", False, *editions(3)),
            "draft_independence_supported": ("boolean", False, original, swedish),
            "draft_expansion_claim_supported": ("boolean", False, *editions(4)),
        })
    return fields


def response_instructions(case: str) -> str:
    if case == "translation":
        return ""
    path = "the displayed filename" if case in ("extraction", "review") else "the project-relative path"
    formats = ", ".join(f"{name} ({spec[0]})" for name, spec in _fields(case).items())
    return (
        "For this benchmark return only one JSON object with each listed field exactly once. "
        'Each field takes an array [value, "file:line", ...]. Use strings for terms exactly as written '
        "and for dates and times, JSON integers or booleans as indicated, and null for unknowns. "
        f"Use {path} and the 1-based physical line counting the record heading as line 1. "
        "Cite only the supporting line for each field from each applicable record, in filename order. "
        f"Required fields are {formats}."
    )


def answer_key(case: str) -> dict:
    if case == "translation":
        return {"rewrite": {"count": 48, "unit": "pickups"}}
    return {"fields": {name: list(spec[1:]) for name, spec in _fields(case).items()}}


def _check_rewrite(answer, expected):
    # Match the entire assertion so negation, extra claims and unrelated counts cannot pass.
    period = r"(?:during|in|over) the (?:trial|pilot)(?: period)?"
    quantity = r"([0-9]+) (pickups|pick-ups|loans|people|customers)"
    verb = r"(?:recorded|registered|counted|logged)"
    active = rf"(?:there were|(?:the library|we) (?:{verb}|had)) {quantity}"
    passive = rf"{quantity} (?:were {verb}|took place)"
    patterns = (
        rf"{period},? {active}", rf"{active} {period}",
        rf"{period},? {passive}", rf"{passive} {period}",
        rf"the (?:trial|pilot) (?:{verb}|had|saw) {quantity}",
    )
    sentence = " ".join(answer.lower().split())
    for pattern in patterns:
        match = re.fullmatch(pattern + r"\.?", sentence)
        if match:
            count, unit = match.groups()
            correct = count == str(expected["count"]) and unit.replace("-", "") == expected["unit"]
            return {"status": "pass" if correct else "fail",
                    "evidence": f"The rewrite attributes {count} {unit} to the trial."}
    return {"status": "unverified", "evidence": "The wording needs a check of the trial, count and unit."}


def _unique_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("Duplicate field")
    return fields


def check_findings(answer: str, key: dict) -> dict:
    if "rewrite" in key:
        return _check_rewrite(answer, key["rewrite"])
    expected = key["fields"]
    try:
        fields = json.loads(answer, object_pairs_hook=_unique_fields)
    except (ValueError, RecursionError):
        return {"status": "fail", "evidence": "Expected a single JSON object with unique fields."}
    if not isinstance(fields, dict) or fields.keys() != expected.keys():
        return {"status": "fail", "evidence": "The answer must contain exactly the required fields."}
    for name, claim in expected.items():
        actual = fields[name]
        # JSON true, 1 and 1.0 compare equal in Python.
        if (not isinstance(actual, list) or not actual
                or type(actual[0]) is not type(claim[0]) or actual[0] != claim[0]):
            return {"status": "fail", "evidence": f"Incorrect value or type for {name}."}
        if actual[1:] != claim[1:]:
            return {"status": "fail", "evidence": f"Incorrect supporting citations for {name}."}
    return {"status": "pass", "evidence": f"All {len(expected)} values, types and supporting citations matched."}
