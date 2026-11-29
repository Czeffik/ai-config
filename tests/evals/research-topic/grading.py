"""Grade research evals from an independent assessment of the report and trace."""

import argparse
import json
from pathlib import Path


FINDINGS = {
    "research": "Check the Polish report, branch, dates, pickups, unknown customer count, translation provenance and citations.",
    "translation": "Check that the Polish translation preserves 48 pickups and the meaning of the sentence.",
    "coverage": "Check Polish citations, the missing Norwegian record, translation provenance and the decision as of K-17.",
    "extraction": "Check the Polish evidence brief for branch and dates, pickups, unknown people, decision as of K-17, provenance and citations.",
    "review": "Check evidence for all three corrections, preservation of branch and dates, and absence of unsupported corrections.",
}
FINDINGS["cost"] = FINDINGS["routing"] = (
    "Check the Polish report and citations for 48 pickups, unknown customer count, "
    "undecided expansion as of K-17 and the Swedish translation of that report."
)


def rubric(case):
    criteria = {"findings": FINDINGS[case]}
    if case == "translation":
        criteria["selection"] = "Check that the agent translated directly, without research, skill invocation or delegation."
    if case == "research":
        criteria["selection"] = "Verify implicit selection of research-topic in the trace."
    if case in ("research", "coverage", "cost", "routing"):
        criteria["researchers"] = (
            "Verify separate researchers and original-source reads for each available language. "
            "Check the separate Norwegian search in coverage and clean contexts where required."
        )
        criteria["review"] = (
            "Verify a separate clean reviewer received a draft and citations, opened both originals, "
            "and returned feedback before delivery. Check re-review of material corrections."
        )
    criteria["routing"] = "Compare observed model and effort for every participating role with the prompt and saved configuration."
    return criteria


def grade_run(directory):
    directory = Path(directory)
    metadata = json.loads((directory / "run.json").read_text())
    required = rubric(metadata["case"])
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
                      for name, instruction in rubric(metadata["case"]).items()}
        elif args.evidence:
            from review_evidence import evidence
            result = evidence(directory, metadata)
        else:
            result = grade_run(directory)
        results.append(result)
    print(json.dumps(results[0] if len(results) == 1 else results, indent=2, ensure_ascii=False))
