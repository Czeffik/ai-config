"""Decide delivery verdicts and comparison eligibility."""

from decimal import Decimal


def verdict(result, review, *, process_criteria, rubric, architecture_rules):
    checks = result["checks"]
    if result["exit_code"] or any(c["status"] == "error" for c in checks.values()):
        return "error"
    if result["routing"] != "pass":
        return "unverified"
    project = result.get("project", "shuttle")
    diagnostics = process_criteria(project)
    judgments = [review.get(key, {}).get("status") for key in rubric(project) if key not in diagnostics]
    outcomes = [c["status"] for c in checks.values()]
    if (not result["clean"] or not result["inputs_intact"] or not result["commits"]
            or "fail" in outcomes or "fail" in judgments):
        return "fail"
    if project == "java":
        architecture = checks.get("architecture", {})
        rules = architecture.get("rules", {})
        if "fail" in rules.values():
            return "fail"
        if (rules != dict.fromkeys(architecture_rules, "pass") or architecture.get("status") != "pass"
                or checks.get("submitted", {}).get("status") != "reported"):
            return "unverified"
    if (result["omitted"] or "unverified" in outcomes
            or any(checks.get(key, {}).get("status") != "pass" for key in ("public", "hidden"))
            or "answer.txt" not in result["hashes"]
            or any(item != "pass" for item in judgments)):
        return "unverified"
    return "pass"



def batch_complete(receipts, grid, interrupted):
    return len(receipts) == len(grid) and not interrupted


def cost_deltas(complete, teams, results):
    """Return eligible cost differences, aligned with the supplied results."""
    deltas = []
    for result in results:
        delta = None
        if (complete and "A" in teams and result["variant"] != "A" and result["status"] == "pass"
                and result["cost_usd"] is not None):
            base = next(a for a in results if a["variant"] == "A" and a["effort"] == result["effort"])
            if base["status"] == "pass" and base["cost_usd"] is not None and Decimal(base["cost_usd"]) > 0:
                delta = (Decimal(result["cost_usd"]) / Decimal(base["cost_usd"]) - 1) * 100
        deltas.append(delta)
    return deltas
