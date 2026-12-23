"""Strict JSON parsing and deterministic grading of cited answers."""

import json

from infrastructure.artifacts import CASES_DIR
from domain.parsing import parse_answer


DIAGNOSTICS = CASES_DIR / "diagnostics"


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
