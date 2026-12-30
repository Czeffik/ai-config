"""Grade saved research evidence locally and accept assessments of unresolved checks."""

from datetime import datetime, timedelta
import json
from pathlib import Path

from domain.fact_checks import check_findings
from domain.grading import (
    GRADING_VERSION, complete_checks, findings_score, grade_criteria, rubric as domain_rubric, task_status,
)
from domain.workflow_checks import workflow_checks
from infrastructure.artifacts import file_digest, fixture_sha256
from infrastructure.fixtures import CASES
from infrastructure.research_roles import child_assignments
from infrastructure.review_evidence import evidence


def rubric(case):
    return domain_rubric(CASES[case]["checks"])


def valid_start(value):
    if not isinstance(value, str):
        return False
    try:
        return datetime.fromisoformat(value).utcoffset() == timedelta(0)
    except ValueError:
        return False


def validate_run_metadata(directory, metadata):
    if not isinstance(metadata, dict):
        raise ValueError(f"Expected a research run record in {directory}")
    recorded = metadata.get("rubric")
    if (not isinstance(recorded, dict) or "findings" not in recorded
            or any(not isinstance(instruction, str) or not instruction.strip() for instruction in recorded.values())):
        raise ValueError(f"Research run requires a saved rubric in {directory}")
    if not valid_start(metadata.get("started_at_utc")):
        raise ValueError(f"Research run requires a saved UTC start time in {directory}")
    if "exit_code" in metadata and type(metadata["exit_code"]) is not int:
        raise ValueError(f"Invalid research client exit code in {directory}")


def read_run_metadata(directory):
    metadata = json.loads((directory / "run.json").read_text())
    validate_run_metadata(directory, metadata)
    return metadata


def saved_observations(directory, protocol):
    for name in ("trace.jsonl", "observations.json"):
        path = directory / name
        if not path.is_file() or file_digest(path) != protocol.get(path.stem + "_sha256"):
            raise ValueError(f"Grading evidence changed since the run: {name}")
    report = json.loads((directory / "observations.json").read_text())
    if not isinstance(report, dict):
        raise ValueError(f"Invalid saved observations in {directory}")
    return report


def successful_evidence(directory, metadata):
    protocol = metadata.get("grading")
    if (not isinstance(protocol, dict) or type(protocol.get("version")) is not int
            or protocol["version"] != GRADING_VERSION):
        raise ValueError(f"Missing or unsupported grading protocol in {directory}")
    if not isinstance(protocol.get("answer_key"), dict) or "answer_sha256" not in protocol:
        raise ValueError(f"Missing grading evidence for the answer in {directory}")
    if not protocol.get("observations_sha256") or not protocol.get("trace_sha256"):
        raise ValueError(f"Missing saved trace or observation hashes in {directory}")

    hashes = metadata.get("sha256")
    if not isinstance(hashes, dict) or not hashes.get("prompt.txt") or not metadata.get("fixture_sha256"):
        raise ValueError(f"Missing saved participant input hashes in {directory}")
    for name, digest in hashes.items():
        path = (directory if name == "prompt.txt" else directory / "project") / name
        if not path.is_file() or file_digest(path) != digest:
            raise ValueError(f"Participant input changed since the run: {name}")
    if fixture_sha256(directory) != metadata["fixture_sha256"]:
        raise ValueError(f"Participant input changed since the run in {directory}")

    report = saved_observations(directory, protocol)
    answer = directory / "answer.txt"
    if (file_digest(answer) if answer.is_file() else None) != protocol["answer_sha256"]:
        raise ValueError(f"Answer changed since the run in {directory}")
    return report, answer.read_text() if answer.is_file() else None


def automatic_checks(directory, metadata):
    if metadata.get("exit_code") != 0:
        return {}
    report, answer = successful_evidence(directory, metadata)
    text = answer or ""
    settings = directory / "project/config/models.json"
    config = json.loads(settings.read_text()) if settings.is_file() else {}
    checks = workflow_checks({**metadata, "answer": text}, report.get("actors", []), config, child_assignments)
    checks["findings"] = findings_score(text, metadata["grading"]["answer_key"], check_findings)
    return complete_checks(checks, metadata["rubric"])


def grade_saved_run(directory, metadata):
    if "exit_code" not in metadata:
        raise ValueError(f"Research run has no recorded client exit code in {directory}")
    required = metadata["rubric"]
    automatic = automatic_checks(directory, metadata)
    path = directory / "assessment.json"
    scores = json.loads(path.read_text()) if path.exists() else {}
    if not isinstance(scores, dict) or set(scores).difference(required):
        raise ValueError(f"Unexpected criteria in {path} for {metadata['case']}")
    criteria = grade_criteria(required, automatic, scores, path)
    return {"status": task_status(criteria, metadata["exit_code"]), "criteria": criteria}


def grade_run(directory):
    directory = Path(directory)
    return grade_saved_run(directory, read_run_metadata(directory))


def grading_output(directory, template, show_evidence):
    if not (template or show_evidence):
        return grade_run(directory)
    metadata = read_run_metadata(directory)
    without_protocol = "grading" not in metadata
    state = metadata.get("publication", {}).get("state")
    partial = without_protocol and state in ("started", "interrupted")
    if template:
        checks = {} if partial else automatic_checks(directory, metadata)
        return {name: {"check": instruction, "status": "unverified", "evidence": ""}
                for name, instruction in metadata["rubric"].items()
                if checks.get(name, {}).get("status", "unverified") == "unverified"}
    if without_protocol and (partial or metadata.get("exit_code") != 0):
        return evidence(directory, metadata)
    report, answer = successful_evidence(directory, metadata)
    return {**report, "answer": answer}
