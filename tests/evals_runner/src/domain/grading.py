"""Validate a single independent assessment criterion."""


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
