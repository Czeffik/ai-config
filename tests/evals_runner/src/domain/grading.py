"""Resolve assessment evidence and derive a task verdict."""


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




def rubric(checks):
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


def saved_rubric(metadata, cases):
    if "rubric" in metadata:
        return metadata["rubric"]
    # Older runs predate saved rubrics and used source and output languages from their own prompt.
    criteria = rubric(cases[metadata["case"]]["checks"])
    criteria["findings"] = "Check every factual, language and citation requirement in the saved prompt against its original source files."
    return criteria



def findings_score(answer, answer_key, check_findings):
    if not answer.strip():
        return {"status": "fail", "evidence": "The client completed without a final answer."}
    return check_findings(answer, answer_key)


def complete_checks(checks, required):
    return {**{criterion: {"status": "unverified", "evidence": "Incomplete participant or event evidence."}
               for criterion in required}, **checks}


def grade_criteria(required, automatic, scores, path, exit_code, answer):
    criteria = {name: resolve_score(name, automatic, scores, path) for name in required}
    if not automatic and exit_code == 0 and not answer.strip():
        criteria["findings"] = {"status": "fail", "evidence": "The client completed without a final answer."}
    return criteria
