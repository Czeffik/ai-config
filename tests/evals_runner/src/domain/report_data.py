"""Read and write the standalone public measurement snapshot.

Version 1 uses named columns and zero-based references into shared values.
Rows and partials have the same observation columns. Only rows carry delta
triples [source UID, USD, score points]. Decimal strings keep source precision.
Historical groups map back to their original members by row index (rows first,
then partials) or by original UID for replaced observations.
"""

from dataclasses import fields
from decimal import MAX_EMAX, MIN_EMIN, ROUND_CEILING, Context, Decimal, DecimalException
from hashlib import sha256
import json
import re

from domain.measurements import (
    DIGEST, KINDS, LABEL, REVISION, Delta, Observation, Rejected, Row, Snapshot,
    _validate_grade_coverage, update,
)
from domain.metric_fields import freeze_metrics, thaw_metrics


VERSION = 1
SHARED = ("at", "kind", "task", "condition", "revision", "match", "variant", "team",
          "client", "provider", "status", "basis")
COLUMNS = tuple(field.name for field in fields(Observation))
DELTAS = ("previous_team", "previous_run")
DECIMAL = re.compile(r"-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?")
ADVICE_TEXT = re.compile(r"[A-Za-z0-9][A-Za-z0-9 ,.()'’!?:%$+–—−-]{0,599}")
UNSAFE_ADVICE = re.compile(
    r"(?i)\b(?:api[ -]?key|password|authorization|access[ -]?token|secret)\s*:"
    r"|\b(?:sk|ghp|github_pat|xox[baprs])[-_][A-Za-z0-9-]{8,}"
    r"|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bAIza[A-Za-z0-9-]{20,}"
    r"|[A-Za-z0-9-]{40,}|(?:^|[ (])\.[A-Za-z][A-Za-z0-9-]*\b"
    r"|\b[A-Za-z0-9-]+\.[A-Za-z][A-Za-z0-9-]*\b"
)


def _json(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def _no_duplicates(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Repeated report object key")
        result[key] = value
    return result


def _reject_constant(_):
    raise ValueError("Expected finite report values")


def _parse(text):
    if not isinstance(text, str):
        raise ValueError("Expected report text")
    return json.loads(text, object_pairs_hook=_no_duplicates, parse_constant=_reject_constant)


def _observation_values(item):
    result = {key: getattr(item, key) for key in COLUMNS}
    for key in ("usd", "score"):
        result[key] = _decimal_text(result[key])
    result["details"] = thaw_metrics(item.details)
    return result


def _decimal_text(value):
    return str(value) if value is not None else None


def _delta_values(delta):
    if delta is None:
        return None
    return [delta.uid, _decimal_text(delta.usd), _decimal_text(delta.score)]


def _row_values(row):
    return [_observation_values(row.observation), *(_delta_values(getattr(row, key)) for key in DELTAS)]


def _scope(item):
    return f"{item.kind}/{item.task}"


def scopes(snapshot):
    """Return all task scopes with complete or partial measurements."""
    return {_scope(row.observation) for row in snapshot.rows} | {_scope(item) for item in snapshot.partials}


def scope_data(snapshot, key):
    """Return expanded public metrics for a single task scope."""
    rows = [_row_values(row) for row in snapshot.rows if _scope(row.observation) == key]
    partials = [_observation_values(item) for item in snapshot.partials if _scope(item) == key]
    if not rows and not partials:
        raise ValueError("Unknown results scope")
    return {
        "rows": sorted(rows, key=lambda row: row[0]["uid"]),
        "partials": sorted(partials, key=lambda item: item["uid"]),
    }


def scope_digest(snapshot, key):
    return sha256(_json(scope_data(snapshot, key)).encode("utf-8")).hexdigest()


def validate_advice(snapshot, advice, *, drop_stale=False):
    """Validate all advice fields, returning only entries bound to scope metrics."""
    if type(advice) is not dict:
        raise ValueError("Expected a results advice object")
    current = {}
    available = scopes(snapshot)
    for key, entry in advice.items():
        parts = key.split("/") if isinstance(key, str) else []
        if len(parts) != 3 or parts[0] not in KINDS or not all(LABEL.fullmatch(p) for p in parts[1:]):
            raise ValueError("Invalid advice scope")
        if type(entry) is not dict or set(entry) != {"digest", "text"}:
            raise ValueError("Expected advice digest and text")
        digest, message = entry["digest"], entry["text"]
        if not isinstance(digest, str) or not DIGEST.fullmatch(digest):
            raise ValueError("Invalid advice digest")
        if (not isinstance(message, str) or not ADVICE_TEXT.fullmatch(message)
                or UNSAFE_ADVICE.search(message) or message != message.strip()):
            raise ValueError("Expected brief plain English advice")
        if key not in available or digest != scope_digest(snapshot, key):
            if drop_stale:
                continue
            raise ValueError("Advice digest does not match current results")
        current[key] = {"digest": digest, "text": message}
    return current


def parse_advice(text):
    return _parse(text)


def _possible_prior_score(score, delta):
    if delta is None:
        return True
    if score is None or delta < -100 or delta > score:
        return False
    # Round up at a precision that represents 100 exactly. Rounded values
    # can land on 100 from below but never from above.
    context = Context(prec=3, rounding=ROUND_CEILING, Emin=MIN_EMIN, Emax=MAX_EMAX)
    return context.subtract(score, delta) <= 100


def _validate_snapshot(snapshot):
    observations = [row.observation for row in snapshot.rows] + list(snapshot.partials)
    uids = {item.uid for item in observations}
    if len(uids) != len(observations):
        raise ValueError("Repeated measurement UID")
    rebuilt = update(Snapshot(), observations)
    if isinstance(rebuilt, Rejected):
        raise ValueError(rebuilt.message)
    if (rebuilt.partials != snapshot.partials
            or rebuilt.rows != tuple(Row(row.observation, row.previous_team) for row in snapshot.rows)):
        raise ValueError("Inconsistent report rows, partials or previous-team deltas")
    for row in snapshot.rows:
        delta = row.previous_run
        if delta is not None:
            _read_delta(_delta_values(delta))
            item = row.observation
            if (delta.uid in uids
                    or not _possible_prior_score(item.score, delta.score)
                    or delta.usd is not None and (item.usd is None or not item.basis or delta.usd > item.usd)):
                raise ValueError("Inconsistent previous-run delta")


def _measurement_ids(snapshot):
    return [row.observation.uid for row in snapshot.rows] + [item.uid for item in snapshot.partials]


def _group_values(groups, snapshot, *, reading):
    if type(groups) is not dict:
        raise ValueError("Expected historical measurement groups")
    uids = _measurement_ids(snapshot)
    refs = {uid: index for index, uid in enumerate(uids)}
    result = {}
    for key, group in groups.items():
        if (not isinstance(key, str) or not LABEL.fullmatch(key) or type(group) is not dict
                or set(group) != {"source_revision", "members", "metrics"}):
            raise ValueError("Invalid historical measurement group")
        source, members = group["source_revision"], group["members"]
        if not isinstance(source, str) or not REVISION.fullmatch(source) or type(members) is not list:
            raise ValueError("Invalid historical measurement source or members")
        ids = []
        for value in members:
            if reading and type(value) is int and 0 <= value < len(uids):
                value = uids[value]
            if not isinstance(value, str) or not LABEL.fullmatch(value):
                raise ValueError("Invalid historical measurement member")
            ids.append(value)
        if not ids or len(ids) != len(set(ids)):
            raise ValueError("Expected distinct historical measurement members")
        metrics = thaw_metrics(freeze_metrics(group["metrics"]))
        _validate_grade_coverage(metrics)
        result[key] = {"source_revision": source, "metrics": metrics,
                       "members": sorted(ids) if reading else [refs.get(uid, uid) for uid in sorted(ids)]}
    return result


def encode(snapshot, advice, groups=None):
    """Validate a snapshot and encode it with an LF after every record line."""
    _validate_snapshot(snapshot)
    advice = validate_advice(snapshot, advice)
    groups = _group_values({} if groups is None else groups, snapshot, reading=False)
    dictionaries = {name: {} for name in SHARED}

    def values(item):
        record = _observation_values(item)
        for key, lookup in dictionaries.items():
            value = _json(record[key])
            record[key] = lookup.setdefault(value, len(lookup))
        return [record[key] for key in COLUMNS]

    rows = [values(row.observation) + [_delta_values(getattr(row, key)) for key in DELTAS]
            for row in snapshot.rows]
    partials = [values(item) for item in snapshot.partials]
    shared = [f"    {_json(key)}: [{','.join(lookup)}]" for key, lookup in dictionaries.items()]
    header = [
        f'  "version": {VERSION}',
        f'  "observation_columns": {_json(COLUMNS)}',
        f'  "delta_columns": {_json(DELTAS)}',
        '  "shared": {\n' + ",\n".join(shared) + "\n  }",
    ]
    lists = [f'  "{key}": [\n' + ",\n".join(f"    {_json(row)}" for row in records) + "\n  ]"
             for key, records in (("rows", rows), ("partials", partials))]
    return "{\n" + ",\n".join([*header, *lists, f'  "groups": {_json(groups)}', f'  "advice": {_json(advice)}']) + "\n}\n"


def _read_decimal(value, *, signed=False):
    if value is None:
        return None
    if not isinstance(value, str) or not DECIMAL.fullmatch(value):
        raise ValueError("Invalid report decimal")
    number = Decimal(value)
    if number < 0 and not signed:
        raise ValueError("Report decimal out of range")
    return number


def _read_delta(values):
    if values is None:
        return None
    if (type(values) is not list or len(values) != 3
            or not isinstance(values[0], str) or not LABEL.fullmatch(values[0])):
        raise ValueError("Invalid report delta")
    return Delta(values[0], _read_decimal(values[1], signed=True), _read_decimal(values[2], signed=True))


def _read_observation(values, shared):
    record = dict(zip(COLUMNS, values, strict=True))
    for key, options in shared.items():
        ref = record[key]
        if type(ref) is not int or not 0 <= ref < len(options):
            raise ValueError("Invalid shared report reference")
        record[key] = options[ref]
    if type(record["team"]) is not list or any(type(member) is not list for member in record["team"]):
        raise ValueError("Expected a team assignment inventory")
    record["team"] = tuple(tuple(member) for member in record["team"])
    record["details"] = freeze_metrics(record["details"])
    for key in ("usd", "score"):
        record[key] = _read_decimal(record[key])
    return Observation(**record)


def _read_snapshot(report):
    expected = {"version", "observation_columns", "delta_columns", "shared", "rows", "partials", "groups", "advice"}
    if (type(report) is not dict or set(report) != expected
            or type(report["version"]) is not int or report["version"] != VERSION
            or report["observation_columns"] != list(COLUMNS) or report["delta_columns"] != list(DELTAS)):
        raise ValueError("Unsupported report schema")
    shared = report["shared"]
    if (type(shared) is not dict or set(shared) != set(SHARED)
            or any(type(options) is not list or len({_json(v) for v in options}) != len(options)
                   for options in shared.values())):
        raise ValueError("Invalid shared report values")
    rows = report["rows"]
    partials = report["partials"]
    if any(type(records) is not list or any(type(record) is not list for record in records)
           for records in (rows, partials)):
        raise ValueError("Invalid report record inventory")
    count = len(COLUMNS)
    if any(len(row) != count + len(DELTAS) for row in rows):
        raise ValueError("Invalid report row length")
    return Snapshot(
        tuple(Row(_read_observation(row[:count], shared), *map(_read_delta, row[count:])) for row in rows),
        tuple(_read_observation(item, shared) for item in partials),
    )


def decode(text):
    """Read a validated measurement snapshot and current advice or raise ValueError."""
    try:
        report = _parse(text)
        snapshot = _read_snapshot(report)
        _validate_snapshot(snapshot)
        advice = validate_advice(snapshot, report["advice"])
        groups = _group_values(report["groups"], snapshot, reading=True)
        # Unused shared entries would bypass observation validation and allow arbitrary data.
        if _parse(encode(snapshot, advice, groups)) != report:
            raise ValueError("Report values are not canonical")
        return snapshot, advice, groups
    except (TypeError, DecimalException, RecursionError) as error:
        raise ValueError("Invalid report value") from error
