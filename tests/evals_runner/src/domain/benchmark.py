"""Common case contracts and deterministic scoring. Keep answer keys out of participant prompts."""

from dataclasses import dataclass
import json
import re

from domain.parsing import parse_answer


PASS_MARK = 80
TASK_CONTRACT = (
    "Use only the supplied files in sources/ as task evidence. Follow any applicable project "
    "instructions and use the matching project skill if available. Work alone, do not modify files "
    "or execute a plan. Return only one JSON object with exactly the requested fields. "
    "Use JSON null for unknowns."
)


@dataclass(frozen=True)
class Case:
    suite: str
    name: str
    prompt: str
    sources: dict
    checks: tuple

    @property
    def conditions(self):
        return ("plain", "rules") if self.suite == "rules" else ("plain", "rules", "skill")


def nonempty(value):
    return isinstance(value, str) and bool(value.strip())


def validate_checks(checks):
    if not isinstance(checks, list) or not checks:
        raise ValueError("Provide weighted checks")
    fields, labels = set(), set()
    for check in checks:
        if not isinstance(check, dict) or set(check) != {"name", "weight", "critical", "expected"}:
            raise ValueError("Each check needs a name, weight, critical flag and expected fields")
        name, weight, expected = check["name"], check["weight"], check["expected"]
        if not nonempty(name) or name in labels:
            raise ValueError("Check names must be nonempty and unique")
        if type(weight) is not int or weight <= 0 or type(check["critical"]) is not bool:
            raise ValueError(f"{name} needs a positive integer weight and a boolean critical flag")
        if (not isinstance(expected, dict) or not expected or fields.intersection(expected)
                or not all(nonempty(key) for key in expected)):
            raise ValueError(f"{name} needs distinct expected fields")
        fields.update(expected)
        labels.add(name)
    if sum(c["weight"] for c in checks) != 100 or not any(c["critical"] for c in checks):
        raise ValueError("Each case needs 100 points and at least one critical check")


def build_case(suite, name, data):
    if not all(re.fullmatch(r"[a-z0-9][a-z0-9-]*", value) for value in (suite, name)):
        raise ValueError("Use lowercase case and suite identifiers")
    if set(data) != {"prompt", "sources", "checks"} or not nonempty(data["prompt"]):
        raise ValueError("Each case needs a prompt, sources and checks")
    sources = data["sources"]
    if (not isinstance(sources, dict) or not sources or
            any(not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]*\.txt", key) or not nonempty(text)
                for key, text in sources.items())):
        raise ValueError("Use simple .txt filenames and nonempty source texts")
    validate_checks(data["checks"])
    return Case(suite, name, data["prompt"] + "\n\n" + TASK_CONTRACT, sources, tuple(data["checks"]))


def grade(case, answer, execution="completed"):
    """Grade exact typed fields, including nested values. Never award points for missing evidence."""
    if execution in ("error", "unverified"):
        return {"status": execution, "score": None, "checks": []}
    if execution != "completed":
        raise ValueError("Unknown execution status")
    try:
        actual = parse_answer(answer)
    except ValueError:
        actual = {}
    known = {field for check in case.checks for field in check["expected"]}
    # Undeclared fields allow contradictory claims outside the scored contract.
    if actual.keys() - known:
        actual = {}
    results = []
    for check in case.checks:
        expected = check["expected"]
        submitted = {key: actual[key] for key in expected if key in actual}
        # Canonical JSON keeps true, 1 and 1.0 distinct even in nested arrays.
        passed = json.dumps(submitted, sort_keys=True) == json.dumps(expected, sort_keys=True)
        results.append({"name": check["name"], "weight": check["weight"], "critical": check["critical"],
                        "status": "pass" if passed else "fail"})
    points = sum(check["weight"] for check in results if check["status"] == "pass")
    passed = points >= PASS_MARK and all(c["status"] == "pass" for c in results if c["critical"])
    return {"status": "pass" if passed else "fail", "score": points, "checks": results}
