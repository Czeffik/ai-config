"""Normalize publishable metrics at their declared scope.

Adapters supply public labels and opaque evidence digests. Null values carry
unavailable measurements. Every record has an explicit field schema.
"""

from collections.abc import Mapping
from datetime import date
from decimal import Context, Decimal, InvalidOperation
import re


def _count(value):
    if type(value) is not int or value < 0:
        raise ValueError("Expected a nonnegative integer")
    return value


def _boolean(value):
    if type(value) is not bool:
        raise ValueError("Expected a boolean")
    return value


def _quantity(value):
    if type(value) not in (int, float, str, Decimal) or not re.fullmatch(
        r"[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?", str(value)
    ):
        raise ValueError("Expected a nonnegative decimal")
    try:
        # Keep malformed exponents and decimal flags local to this conversion.
        quantity = Decimal(str(value), context=Context(traps=[InvalidOperation]))
        return format(quantity, "G")
    except InvalidOperation:
        raise ValueError("Expected a finite decimal") from None


def _score(value):
    points = _quantity(value)
    if Decimal(points) > 100:
        raise ValueError("Expected a score out of 100")
    return points


def _matching(value, pattern):
    if type(value) is not str or not re.fullmatch(pattern, value):
        raise ValueError("Invalid metric identifier")
    return value


LABEL = r"[a-z0-9][a-z0-9_-]{0,63}(?::[a-z0-9][a-z0-9_-]{0,63})?"


def _label(value):
    return _matching(value, LABEL)


def _task(value):
    return _matching(value, rf"{LABEL}/{LABEL}")


def _versioned_label(value):
    return _matching(value, r"[a-z0-9](?:[a-z0-9_-]|\.[0-9]){0,95}")


def _digest(value):
    return _matching(value, r"[0-9a-f]{64}")


def _revision(value):
    return _matching(value, r"[0-9a-f]{40}|[0-9a-f]{64}")


def _candidate(value):
    return _matching(value, r"[0-9a-f]{32}")


def _date(value):
    if type(value) is str and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        try:
            return date.fromisoformat(value).isoformat()
        except ValueError:
            pass
    raise ValueError("Expected an ISO date")


def _status(value):
    return _matching(value, r"pass|fail|unverified|error|interrupted|reported|skipped")


def _price_kind(value):
    return _matching(value, r"estimated|reported")


def _fields(validator, names):
    return dict.fromkeys(names.split(), validator)


TOKEN_CATEGORIES = (
    "input_tokens cached_input_tokens uncached_input_tokens output_tokens "
    "reasoning_tokens cache_write_input_tokens cache_read_input_tokens "
    "cache_creation_input_tokens total_tokens uncached_input cached_input output"
)
USAGE = _fields(_count, TOKEN_CATEGORIES)
PRICING = {
    "usd": _quantity,
    "price_basis": _label,
    "price_kind": _price_kind,
    "price_date": _date,
}
MEASUREMENT = {
    **PRICING,
    **_fields(_quantity, "seconds elapsed_seconds participant_seconds"),
    **_fields(_count, "attempts retries failures responses tokens"),
    "usage": USAGE,
    "complete": _boolean,
}
SEGMENT_COUNTS = _fields(_count, "expected_segments observed_segments finalized_segments priced_segments")
ASSIGNMENT = {
    **_fields(_label, "role phase skill provider requested_provider observed_provider"),
    **_fields(_label, "requested_effort observed_effort"),
    **_fields(_versioned_label, "client requested_model observed_model"),
    "task": _task,
}
COVERAGE = _fields(_count, "checked graded passed total critical")
CHECK = {
    **_fields(_count, "checked graded passed total"),
    "id": _label,
    "status": _status,
    "critical": _boolean,
    "weight": _count,
    "scope": _label,
    "evidence_hash": _digest,
}
SEGMENT = {
    **MEASUREMENT,
    **ASSIGNMENT,
    "id": _digest,
    "attempt_id": _digest,
    "agent_id": _digest,
    "receipt_hash": _digest,
    "usage_observed": _boolean,
}
AGENT = {
    **MEASUREMENT,
    **SEGMENT_COUNTS,
    **ASSIGNMENT,
    "agent_id": _digest,
    "segments": (SEGMENT,),
}
RATE = {
    "model": _versioned_label,
    "provider": _label,
    "price_basis": _label,
    "price_date": _date,
    "rates_usd_per_million": _fields(_quantity, TOKEN_CATEGORIES),
}
REPORTED_MODEL_COST = {
    "model": _versioned_label,
    "usd": _quantity,
    "price_kind": _price_kind,
    "price_basis": lambda value: _matching(value, r"list|managed"),
}
CHECKPOINT = {
    "id": _digest,
    "revision": _revision,
    "correction": _boolean,
}
METRICS = {
    **MEASUREMENT,
    **ASSIGNMENT,
    **_fields(_label, "scope provenance suite tier"),
    **_fields(_versioned_label, "rubric version"),
    **_fields(_count, "reads commits omitted critical"),
    **SEGMENT_COUNTS,
    **_fields(_boolean, "loaded clean inputs_intact"),
    **_fields(_revision, "revision delivered_revision base_revision source_revision"),
    **_fields(_digest, "starter_hash grader_hash architecture_hash image_hash result_hash assessment_hash "
                      "receipt_hash input_hash evidence_hash configuration_hash decisions_hash"),
    "agents": (AGENT,),
    "segments": (SEGMENT,),
    "checks": (CHECK,),
    "rates": (RATE,),
    "model_costs": (REPORTED_MODEL_COST,),
    "coverage": COVERAGE,
    "candidate_id": _candidate,
    "checkpoint": CHECKPOINT,
    "checkpoint_ancestors": (CHECKPOINT,),
    "provisional_grade": {
        "revision": _revision, "checkpoint_id": _digest, "assessment_hash": _digest, "score": _score,
        "verified": _boolean, "critical": _count, "coverage": COVERAGE,
    },
    "date": _date,
    "routing": _status,
    "score": _score,
}


def _metric_value(value, schema, thawing):
    if value is None:
        return None
    if isinstance(schema, dict):
        return _record(value, schema, thawing)
    if isinstance(schema, tuple):
        types = (tuple,) if thawing else (list, tuple)
        if type(value) not in types:
            raise ValueError("Expected a metric inventory")
        records = (_record(item, schema[0], thawing) for item in value)
        return list(records) if thawing else tuple(records)
    return schema(value)


def _record(record, schema, thawing):
    if thawing and type(record) is tuple:
        items = record
    elif not thawing and isinstance(record, Mapping):
        items = record.items()
    else:
        raise ValueError("Expected a metric record")

    result = {}
    for pair in items:
        if type(pair) is not tuple or len(pair) != 2:
            raise ValueError("Expected a metric field pair")
        key, value = pair
        if type(key) is not str or key not in schema or key in result:
            raise ValueError("Unknown or repeated metric field")
        result[key] = _metric_value(value, schema[key], thawing)
    return result if thawing else tuple(sorted(result.items()))


def freeze_metrics(mapping):
    """Return canonical immutable metrics or raise ValueError for unsupported data."""
    return _record(mapping, METRICS, False)


def thaw_metrics(frozen):
    """Return a fresh plain dictionary with list inventories."""
    return _record(frozen, METRICS, True)
