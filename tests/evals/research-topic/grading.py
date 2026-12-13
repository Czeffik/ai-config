"""Grade research evals from an independent assessment of the report and trace."""

import argparse
import json
from pathlib import Path


CASES = json.loads(Path(__file__).with_name("cases.json").read_text())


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


def grade_run(directory):
    directory = Path(directory)
    metadata = json.loads((directory / "run.json").read_text())
    required = saved_rubric(metadata)
    path = directory / "assessment.json"
    scores = json.loads(path.read_text()) if path.exists() else {}
    if not isinstance(scores, dict) or set(scores).difference(required):
        raise ValueError(f"Unexpected criteria in {path} for {metadata['case']}")
    criteria = {name: criterion_score(name, scores, path) for name in required}
    answer = directory / "answer.txt"
    if metadata["exit_code"] == 0 and (not answer.is_file() or not answer.read_text().strip()):
        criteria["findings"] = {"status": "fail", "evidence": "The client completed without a final answer."}
    return {"status": task_status(criteria, metadata["exit_code"]), "criteria": criteria}


def grading_output(directory, template, show_evidence):
    if not (template or show_evidence):
        return grade_run(directory)
    metadata = json.loads((directory / "run.json").read_text())
    if template:
        return {name: {"check": instruction, "status": "unverified", "evidence": ""}
                for name, instruction in saved_rubric(metadata).items()}
    from review_evidence import evidence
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
