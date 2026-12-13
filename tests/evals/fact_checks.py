"""Strict JSON parsing and deterministic grading of cited answers."""

import json
import math
from pathlib import Path
import re


DIAGNOSTICS = Path(__file__).resolve().parent / "diagnostics"


def _unique_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("Duplicate field")
    return fields


def _finite_number(token):
    number = float(token)
    if not math.isfinite(number):
        raise ValueError("Non-finite number")
    return number


def parse_answer(text: str) -> dict:
    """Accept exactly one object with unique keys and finite numbers at every depth."""
    if not isinstance(text, str):
        raise ValueError("Expected JSON text")
    try:
        answer = json.loads(text, object_pairs_hook=_unique_fields,
                            parse_constant=_finite_number, parse_float=_finite_number)
    except RecursionError as exc:
        raise ValueError("Excessive JSON nesting") from exc
    if not isinstance(answer, dict):
        raise ValueError("Expected a JSON object")
    return answer


def _contract(case):
    cases = parse_answer((DIAGNOSTICS / "cases.json").read_text())
    if case not in cases:
        raise ValueError(f"No factual contract for {case!r}")
    return cases[case]


def _fields(contract):
    """Each field specifies a public format, a private answer and supporting lines."""
    groups = parse_answer((DIAGNOSTICS / "fields.json").read_text())
    fields = {}
    for group in contract["fieldGroups"]:
        for name, (description, value, *citations) in groups[group].items():
            if name in fields:
                raise ValueError(f"Repeated field {name!r} in group {group!r}")
            if contract.get("inlineSources"):
                citations = [line.removeprefix("sources/") for line in citations]
            fields[name] = (description, value, *citations)
    return fields


def response_instructions(case: str) -> str:
    contract = _contract(case)
    if "rewrite" in contract:
        return ""
    path = "the displayed filename" if contract.get("inlineSources") else "the project-relative path"
    formats = ", ".join(f"{name} ({spec[0]})" for name, spec in _fields(contract).items())
    return (
        "For this benchmark return only one JSON object with each listed field exactly once. "
        'Each field takes an array [value, "file:line", ...]. Use strings for terms exactly as written '
        "and for dates and times, JSON integers or booleans as indicated, and null for unknowns. "
        f"Use {path} and the 1-based physical line counting the record heading as line 1. "
        "Cite only the supporting line for each field from each applicable record, in filename order. "
        f"Required fields are {formats}."
    )


def answer_key(case: str) -> dict:
    contract = _contract(case)
    if "rewrite" in contract:
        return {"rewrite": contract["rewrite"]}
    return {"fields": {name: list(spec[1:]) for name, spec in _fields(contract).items()}}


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


def check_findings(answer: str, key: dict) -> dict:
    if "rewrite" in key:
        return _check_rewrite(answer, key["rewrite"])
    expected = key["fields"]
    try:
        fields = parse_answer(answer)
    except ValueError:
        return {"status": "fail", "evidence": "Expected a single JSON object with unique fields."}
    if fields.keys() != expected.keys():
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
