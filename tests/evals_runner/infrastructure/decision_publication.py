"""Convert private decision receipts into the public measurement contract."""

from pathlib import Path

from domain.pricing import STANDARD_PRICES
from domain.benchmark import grade
from domain.decision_publication import _rates, _setting, _unknown_part, _usage, observation
from infrastructure.decision_inputs import protocol
from domain.trials import digest, trials
from domain.parsing import parse_answer
import infrastructure.matrix_checkpoint as checkpoint
from domain.pricing import attempt_cost
from domain.measurements import REVISION
from infrastructure.participant import submission


def _events(path):
    try:
        events = [parse_answer(line) for line in path.read_text().splitlines()]
    except ValueError:
        return []
    if any(not isinstance(event, dict) for event in events):
        return []
    return events


def _attempt(path, record, case, condition, input_hash, batch, uid, terms, rates):
    if ((record["suite"], record["case"], record["condition"]) != (case.suite, case.name, condition)
            or record["input_sha256"] != input_hash):
        raise ValueError(f"Inconsistent participant inputs or attempt order in {path}")
    model = batch["model"]
    effort = batch["effort"] or batch.get("observed_effort")
    state, answer, _, loaded = submission(path, record, case, model, effort)
    receipt = digest(record)
    part_id = digest([uid, receipt])
    part = {"id": part_id, "attempt_id": part_id, "receipt_hash": receipt,
            "seconds": record["seconds"], "participant_seconds": record["seconds"],
            "failures": int(state != "completed")}
    events = _events(path / "trace.jsonl")
    usage = _usage(events)
    if usage:
        part.update(usage=usage, complete=True)
        if "input_tokens" in usage and "output_tokens" in usage:
            part["tokens"] = usage["input_tokens"] + usage["output_tokens"]
    if state == "completed":
        observed = record["observed"]
        part.update(observed_model=observed["model"], observed_effort=observed["effort"])
        if terms.get("price_date") and (usd := attempt_cost(events, rates)) is not None:
            part.update(terms, usd=usd)
    return part, grade(case, answer, state), loaded


def _observation(root, index, case, condition, record, input_hash, batch, setting, prices, retryable):
    uid = digest([batch["id"], case.suite, case.name, condition])
    terms, rates, rate_details = _rates(prices, batch["model"])
    path = root / f"{index:03d}"
    parts = []
    for name in sorted(batch.get("archives", {})):
        if not name.startswith(f"interrupted-{index:03d}-"):
            continue
        archive = root / name
        receipt = archive / "interrupted.json"
        if receipt.is_file():
            part, _, _ = _attempt(archive, checkpoint.load(receipt), case, condition,
                                  input_hash, batch, uid, terms, rates)
        else:
            part = _unknown_part(uid, name.rsplit("-", 1)[1])
        parts.append(part)
    if record is None:
        attempt = batch.get("active_slots", {}).get(path.name)
        if attempt and path.is_dir():
            parts.append(_unknown_part(uid, attempt))
        if not parts:
            return None

    result = loaded = None
    if record is not None:
        part, result, loaded = _attempt(path, record, case, condition, input_hash, batch, uid, terms, rates)
        parts.append(part)
    return observation(case, condition, input_hash, batch, setting, uid, terms, rate_details,
                       parts, result, loaded, retryable)


def observations(root, cases, batch, *, prices=None, tier=None, portable_effort=None,
                 expected_inputs=None, retryable=False):
    """Use only the original committed inputs, recorded attempts and trusted rubric."""
    root = Path(root)
    if not REVISION.fullmatch(batch["revision"]):
        raise ValueError("Publication requires a committed measured revision")
    expected_protocol = protocol(
        cases, batch["model"], batch["effort"], batch["client"], batch.get("observed_effort")
    )
    if expected_protocol != batch["protocol"]:
        raise ValueError("Publish with the original benchmark and participant settings")
    jobs = list(trials(cases))
    inputs = expected_inputs if expected_inputs is not None else batch.get("inputs")
    if inputs is None:
        inputs = checkpoint.fingerprints(jobs)
    records = batch["records"]
    if len(inputs) != len(jobs) or not isinstance(records, list) or len(records) > len(jobs):
        raise ValueError("Invalid decision inputs or receipt inventory")
    records = records + [None] * (len(jobs) - len(records))
    setting = _setting(batch, tier, portable_effort)
    prices = STANDARD_PRICES["openai"] if prices is None else prices
    return tuple(
        observation
        for index, ((case, condition), record, input_hash) in enumerate(zip(jobs, records, inputs, strict=True), 1)
        if (observation := _observation(root, index, case, condition, record, input_hash, batch,
                                        setting, prices, retryable)) is not None
    )
