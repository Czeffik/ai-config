"""Regrade saved decision attempts without launching participants."""

from benchmark import grade
from decision_inputs import protocol, trials
from matrix_checkpoint import load
from participant import submission


def collect(root, cases):
    data = load(root / "batch.json", legacy=True)
    model, effort = data["model"], data["effort"]
    observed_effort = data.get("observed_effort")
    if protocol(cases, model, effort, data["client"], observed_effort) != data["protocol"]:
        raise ValueError("Regrade with the original benchmark and participant settings")
    records = data.pop("records")
    if len(records) != len(list(trials(cases))) or any(record is None for record in records):
        raise ValueError("Incomplete batch. Use --collect BATCH --publish to refresh evidenced results.")
    attempts = []
    for index, ((case, condition), record) in enumerate(zip(trials(cases), records, strict=True), 1):
        if (case.suite, case.name, condition) != (record["suite"], record["case"], record["condition"]):
            raise ValueError("Inconsistent attempt order or conditions")
        directory = root / f"{index:03d}"
        state, answer, tokens, loaded = submission(directory, record, case, model, effort or observed_effort)
        attempts.append({**record, "tokens": tokens, "loaded": loaded, **grade(case, answer, state)})
    return {**data, "attempts": attempts}
