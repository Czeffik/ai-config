"""Grade saved research evidence locally and accept assessments of unresolved checks."""

import argparse
import json
from pathlib import Path

from fact_checks import check_findings
from fixtures import CASES, file_digest, fixture_sha256
from review_evidence import evidence
from workflow_checks import workflow_checks


def rubric(case):
    checks = CASES[case]["checks"]
    criteria = {"findings": "Verify that the answer is in English. " + checks["findings"]}
    if checks.get("selection") == "direct":
        criteria["selection"] = "Check for a direct response without research, skill invocation or delegation."
    elif checks.get("selection") == "implicit":
        criteria["selection"] = "Verify implicit selection of research-topic in the trace."
    if "assignment" in checks:
        criteria["researchers"] = checks["assignment"]
    elif checks.get("researchers"):
        editions = ", ".join(checks["researchers"])
        criteria["researchers"] = (
            f"Verify a separate researcher for each requested edition ({editions}). Check original-source "
            "reads for supplied editions, searches for missing editions, and clean contexts where required."
        )
        criteria["review"] = (
            "Verify a separate clean reviewer received a draft and citations, opened both originals, "
            "and returned feedback before delivery. Check re-review of material corrections."
        )
    criteria["routing"] = "Compare observed model and effort for every participating role with the prompt and saved configuration."
    return criteria


def saved_rubric(metadata):
    if "rubric" in metadata:
        return metadata["rubric"]
    # Older runs predate saved rubrics and used source and output languages from their own prompt.
    criteria = rubric(metadata["case"])
    criteria["findings"] = "Check every factual, language and citation requirement in the saved prompt against its original source files."
    return criteria


def criterion_score(name, scores, path):
    missing = "No independent assessment recorded."
    if name not in scores:
        return {"status": "unverified", "evidence": missing}
    score = scores[name]
    if not isinstance(score, dict) or score.get("status") not in ("pass", "fail", "unverified"):
        raise ValueError(f"Invalid {name} status in {path}")
    evidence = score.get("evidence")
    if not isinstance(evidence, str) or (score["status"] != "unverified" and not evidence.strip()):
        raise ValueError(f"Missing {name} evidence in {path}")
    return {"status": score["status"], "evidence": evidence or missing}


def task_status(criteria, exit_code):
    statuses = {score["status"] for score in criteria.values()}
    if "fail" in statuses:
        return "fail"
    if "unverified" in statuses or exit_code:
        return "unverified"
    return "pass"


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
        checks = workflow_checks({**metadata, "answer": text}, report.get("actors", []), config)
    checks["findings"] = check_findings(text, protocol["answer_key"]) if text.strip() else {
        "status": "fail", "evidence": "The client completed without a final answer."}
    for criterion in saved_rubric(metadata):
        checks.setdefault(criterion, {"status": "unverified", "evidence": "Incomplete participant or event evidence."})
    return checks


def resolve_score(name, automatic, scores, path):
    manual = criterion_score(name, scores, path)
    check = automatic.get(name)
    if check is None:
        return manual
    # A confirmed failure wins. Independent evidence can settle inconclusive checks.
    if check["status"] != "fail" and manual["status"] == "fail":
        return {**manual, "method": "independent"}
    if check["status"] == "unverified" and manual["status"] == "pass":
        return {**manual, "method": "independent"}
    return {**check, "method": "automatic"}


def grade_run(directory):
    directory = Path(directory)
    metadata = json.loads((directory / "run.json").read_text())
    required = saved_rubric(metadata)
    path = directory / "assessment.json"
    scores = json.loads(path.read_text()) if path.exists() else {}
    if not isinstance(scores, dict) or set(scores).difference(required):
        raise ValueError(f"Unexpected criteria in {path} for {metadata['case']}")
    automatic = automatic_checks(directory, metadata)
    criteria = {name: resolve_score(name, automatic, scores, path) for name in required}
    answer = directory / "answer.txt"
    if not automatic and metadata["exit_code"] == 0 and (not answer.is_file() or not answer.read_text().strip()):
        criteria["findings"] = {"status": "fail", "evidence": "The client completed without a final answer."}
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directories", nargs="+", type=Path, metavar="RUN")
    options = parser.add_mutually_exclusive_group()
    options.add_argument("--template", action="store_true", help="Print an assessment.json template for one run")
    options.add_argument("--evidence", action="store_true", help="Print local evidence for independent review")
    args = parser.parse_args()
    if args.template and len(args.directories) != 1:
        parser.error("--template accepts exactly one run")
    results = [grading_output(directory, args.template, args.evidence) for directory in args.directories]
    print(json.dumps(results[0] if len(results) == 1 else results, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
