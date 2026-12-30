"""Run and publish decision evaluation batches."""

import subprocess
import tempfile
from pathlib import Path
from uuid import uuid4

from infrastructure.artifacts import SUITE
from infrastructure.decision_collection import collect
from infrastructure.decision_inputs import measured_revision, protocol
from domain.trials import trials
from infrastructure.participant import invoke, login, submission


def publish_decisions(root, cases, *, active_revision=None, pages):
    from infrastructure.decision_publication import observations
    import infrastructure.matrix_checkpoint as checkpoint
    import domain.matrix_checkpoint as matrix_rules
    from infrastructure.report_store import publish

    batch = checkpoint.load_standalone(root)
    revision = measured_revision()
    if active_revision is not None and revision != active_revision:
        raise ValueError("The measured revision changed during the comparison")
    checkpoint.check_revision(batch["revision"], revision)
    jobs = list(trials(cases))
    inputs = checkpoint.fingerprints(jobs)
    if inputs != batch["inputs"]:
        raise ValueError("Participant inputs changed. " + matrix_rules.recovery(batch))
    checkpoint.verify_started_slots(root, batch, len(jobs))
    evidence = observations(root, cases, batch, expected_inputs=inputs)
    if evidence:
        if measured_revision() != revision:
            raise ValueError("The measured revision changed during validation")
        publish(evidence, pages=pages)
        print(f"Published observations: {len(evidence)} · {SUITE / 'latest.json'}")


def measure(cases, model, effort, suite, tier, portable_effort, pages):
    from domain.decision_publication import validate_setting
    import infrastructure.matrix_checkpoint as checkpoint
    import domain.matrix_checkpoint as matrix_rules
    from infrastructure.report_store import validate_current

    validate_setting(model, effort)
    validate_current()
    revision = measured_revision()
    jobs = list(trials(cases))
    inputs = checkpoint.fingerprints(jobs)
    if measured_revision() != revision:
        raise ValueError("The measured revision changed during preparation")
    auth = login()
    client = subprocess.check_output(["codex", "--version"], text=True, timeout=15).strip()
    root = Path(tempfile.mkdtemp(prefix="ai-config-eval-")).resolve()
    batch = {"version": checkpoint.STANDALONE_VERSION, "id": uuid4().hex, "utc": checkpoint.utc_now(),
             "revision": revision, "client": client, "model": model, "effort": effort,
             "suite": suite, "tier": tier, "portable_effort": portable_effort, "inputs": inputs,
             "protocol": protocol(cases, model, effort, client), "records": [None] * len(jobs)}
    checkpoint.save(root / "batch.json", batch)
    print(f"Raw runs: {root}", flush=True)
    try:
        for index, (case, condition) in enumerate(jobs, 1):
            if measured_revision() != revision:
                raise ValueError("The measured revision changed during the comparison")
            print(f"{index}/{len(jobs)} {case.suite}/{case.name} · {condition}", flush=True)
            slot = f"{index:03d}"
            checkpoint.grant_attempt(root, batch, slot)
            checkpoint.activate_attempt(root, batch, slot)
            record = invoke(root / slot, case, condition, model, effort, auth)
            checkpoint.retain_receipt(batch, index, record)
            if effort is None and index == 1:
                observed = record["observed"].get("effort")
                batch["observed_effort"] = observed
                batch["protocol"] = protocol(cases, model, effort, client, observed)
            checkpoint.save(root / "batch.json", batch)
            if record["exit_code"]:
                raise ValueError(f"Client failed. See {root}/{slot}/stderr.log. Stopped before further calls.")
            expected = effort or batch.get("observed_effort")
            if submission(root / slot, record, case, model, expected)[0] != "completed":
                raise ValueError(f"Unverified client response, model or effort in attempt {index}. See {root}/batch.json.")
    finally:
        publish_decisions(root, cases, active_revision=revision, pages=pages)
    return collect(root, cases)
