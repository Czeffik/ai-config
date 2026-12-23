"""Grade cited findings from supplied answers and keys."""

import re

from domain.parsing import parse_answer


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
