"""Parse strict JSON answers without external effects."""

import json
import math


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
