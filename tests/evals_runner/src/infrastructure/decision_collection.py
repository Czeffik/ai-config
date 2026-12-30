"""Regrade saved decision attempts without launching participants."""

from domain.benchmark import grade
from domain.collection import validate_attempt, validate_batch, validate_protocol
from infrastructure.decision_inputs import protocol
from domain.trials import trials
from infrastructure.matrix_checkpoint import load_standalone
from infrastructure.participant import submission


def collect(root, cases):
    return regrade(root, cases, load_standalone(root))


def regrade(root, cases, data):
    model, effort = data["model"], data["effort"]
    observed_effort = data.get("observed_effort")
    expected_protocol = protocol(cases, model, effort, data["client"], observed_effort)
    validate_protocol(data, expected_protocol)
    records = data["records"]
    validate_batch(records, len(list(trials(cases))))
    data = {key: value for key, value in data.items() if key != "records"}
    attempts = []
    for index, ((case, condition), record) in enumerate(zip(trials(cases), records, strict=True), 1):
        validate_attempt(case, condition, record)
        directory = root / f"{index:03d}"
        state, answer, tokens, loaded = submission(directory, record, case, model, effort or observed_effort)
        attempts.append({**record, "tokens": tokens, "loaded": loaded, **grade(case, answer, state)})
    return {**data, "attempts": attempts}
