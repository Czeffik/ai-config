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
    if checks.get("researchers"):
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


def grade_run(directory):
    directory = Path(directory)
    metadata = json.loads((directory / "run.json").read_text())
    required = saved_rubric(metadata)
    path = directory / "assessment.json"
    scores = json.loads(path.read_text()) if path.exists() else {}
    if not isinstance(scores, dict) or set(scores).difference(required):
        raise ValueError(f"Unexpected criteria in {path} for {metadata['case']}")
    criteria = {}
    for name in required:
        score = scores.get(name, {"status": "unverified", "evidence": "No independent assessment recorded."})
        if not isinstance(score, dict) or score.get("status") not in ("pass", "fail", "unverified"):
            raise ValueError(f"Invalid {name} status in {path}")
        if not isinstance(score.get("evidence"), str) or (score["status"] != "unverified" and not score["evidence"].strip()):
            raise ValueError(f"Missing {name} evidence in {path}")
        criteria[name] = {"status": score["status"], "evidence": score["evidence"] or "No independent assessment recorded."}
    answer = directory / "answer.txt"
    if metadata["exit_code"] == 0 and (not answer.is_file() or not answer.read_text().strip()):
        criteria["findings"] = {"status": "fail", "evidence": "The client completed without a final answer."}
    statuses = {score["status"] for score in criteria.values()}
    if "fail" in statuses:
        status = "fail"
    elif "unverified" in statuses or metadata["exit_code"]:
        status = "unverified"
    else:
        status = "pass"
    return {"status": status, "criteria": criteria}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directories", nargs="+", type=Path, metavar="RUN")
    options = parser.add_mutually_exclusive_group()
    options.add_argument("--template", action="store_true", help="Print an assessment.json template for one run")
    options.add_argument("--evidence", action="store_true", help="Print local evidence for independent review")
    args = parser.parse_args()
    if args.template and len(args.directories) != 1:
        parser.error("--template accepts exactly one run")
    results = []
    for directory in args.directories:
        metadata = json.loads((directory / "run.json").read_text())
        if args.template:
            result = {name: {"check": instruction, "status": "unverified", "evidence": ""}
                      for name, instruction in saved_rubric(metadata).items()}
        elif args.evidence:
            from review_evidence import evidence
            result = evidence(directory, metadata)
        else:
            result = grade_run(directory)
        results.append(result)
    print(json.dumps(results[0] if len(results) == 1 else results, indent=2, ensure_ascii=False))
