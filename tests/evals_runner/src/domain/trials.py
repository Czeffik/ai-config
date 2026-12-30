"""Order decision trials and fingerprint supplied protocol data."""

from collections import deque
from hashlib import sha256
import json


def trials(cases):
    for index, case in enumerate(cases):
        # Reverse adjacent comparisons to vary which condition goes first.
        for condition in (case.conditions if index % 2 == 0 else case.conditions[::-1]):
            yield case, condition


def pending_cases(trials, records):
    groups = {}
    for index, ((case, _), record) in enumerate(zip(trials, records, strict=True), 1):
        if record is None:
            groups.setdefault((case.suite, case.name), deque()).append(index)
    return deque(groups.values())


def digest(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
