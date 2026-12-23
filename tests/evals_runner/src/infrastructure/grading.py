"""Grade saved research evidence locally and accept assessments of unresolved checks."""

import json
from pathlib import Path

from domain.fact_checks import check_findings
from domain.grading import (complete_checks, findings_score, grade_criteria,
                            rubric as domain_rubric, saved_rubric as domain_saved_rubric, task_status)
from infrastructure.fixtures import CASES, file_digest, fixture_sha256
from infrastructure.review_evidence import evidence
from domain.workflow_checks import workflow_checks
from infrastructure.research_roles import child_assignments


def rubric(case):
    return domain_rubric(CASES[case]["checks"])


def saved_rubric(metadata):
    return domain_saved_rubric(metadata, CASES)


def saved_observations(directory, protocol):
    for name in ("trace.jsonl", "observations.json"):
        path = directory / name
        if not path.is_file() or file_digest(path) != protocol[path.stem + "_sha256"]:
            raise ValueError(f"Grading evidence changed since the run: {name}")
    return json.loads((directory / "observations.json").read_text())


def automatic_checks(directory, metadata):
    protocol = metadata.get("grading")
    if not protocol or metadata["exit_code"] != 0:
        return {}
    if protocol.get("version") != 1:
        raise ValueError(f"Unknown grading protocol in {directory}")
    if "fixture_sha256" in metadata and fixture_sha256(directory) != metadata["fixture_sha256"]:
        raise ValueError(f"Participant input changed since the run in {directory}")
    for name, digest in metadata["sha256"].items():
        path = (directory if name == "prompt.txt" else directory / "project") / name
        if not path.is_file() or file_digest(path) != digest:
            raise ValueError(f"Participant input changed since the run: {name}")

    answer = directory / "answer.txt"
    if (file_digest(answer) if answer.is_file() else None) != protocol["answer_sha256"]:
        raise ValueError(f"Answer changed since the run in {directory}")
    text = answer.read_text() if answer.is_file() else ""
    checks = {}
    if "observations_sha256" in protocol:
        report = saved_observations(directory, protocol)
        settings = directory / "project/config/models.json"
        config = json.loads(settings.read_text()) if settings.is_file() else {}
        checks = workflow_checks({**metadata, "answer": text}, report.get("actors", []), config, child_assignments)
    checks["findings"] = findings_score(text, protocol["answer_key"], check_findings)
    return complete_checks(checks, saved_rubric(metadata))


def grade_run(directory):
    directory = Path(directory)
    metadata = json.loads((directory / "run.json").read_text())
    required = saved_rubric(metadata)
    path = directory / "assessment.json"
    scores = json.loads(path.read_text()) if path.exists() else {}
    if not isinstance(scores, dict) or set(scores).difference(required):
        raise ValueError(f"Unexpected criteria in {path} for {metadata['case']}")
    automatic = automatic_checks(directory, metadata)
    answer = directory / "answer.txt"
    text = answer.read_text() if not automatic and metadata["exit_code"] == 0 and answer.is_file() else ""
    criteria = grade_criteria(required, automatic, scores, path, metadata["exit_code"], text)
    return {"status": task_status(criteria, metadata["exit_code"]), "criteria": criteria}


def grading_output(directory, template, show_evidence):
    if not (template or show_evidence):
        return grade_run(directory)
    metadata = json.loads((directory / "run.json").read_text())
    if template:
        checks = automatic_checks(directory, metadata)
        return {name: {"check": instruction, "status": "unverified", "evidence": ""}
                for name, instruction in saved_rubric(metadata).items()
                if checks.get(name, {}).get("status", "unverified") == "unverified"}
    protocol = metadata.get("grading", {})
    if "observations_sha256" in protocol:
        report = saved_observations(directory, protocol)
        answer = directory / "answer.txt"
        return {**report, "answer": answer.read_text() if answer.is_file() else None}
    return evidence(directory, metadata)
