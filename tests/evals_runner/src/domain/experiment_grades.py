"""Validate grader findings and derive an experiment decision from recorded observations."""

from fractions import Fraction

from domain.comparison import combined
from domain.experiment import fields
from domain.experiment_release import assess, validate_judge
from domain.trials import digest
from domain.wallet_trends import behavior_score


RESULT_FIELDS = ("status", "score", "reason", "evidence")
STATUSES = ("pass", "fail", "reported", "unverified", "incomplete", "error")
OBSERVED = ("pass", "fail", "reported")


def _result(status, reason, *, score=None, evidence=""):
    return {"status": status, "score": score, "reason": reason, "evidence": evidence}


def finding(spec, response):
    fields(response, *RESULT_FIELDS)
    status, score, reason, evidence = (response[key] for key in RESULT_FIELDS)
    if status not in STATUSES or not isinstance(reason, str) or not reason.strip() or not isinstance(evidence, str):
        raise ValueError(f"Invalid result from grader {spec['name']}")
    if (status in OBSERVED or score is not None) and not evidence.strip():
        raise ValueError(f"Missing evidence from grader {spec['name']}")
    scale = spec.get("range")
    normalized = None
    if score is not None:
        # Wallet's hidden scenarios can be fully observed with an unresolved product gate.
        observed = status in OBSERVED or (spec.get("builtin") == "wallet" and status == "unverified")
        if not observed or not scale or type(score) not in (int, float) or not scale[0] <= score <= scale[1]:
            raise ValueError(f"Invalid score from grader {spec['name']}")
        lower, upper = map(Fraction, scale)
        normalized = float((Fraction(score) - lower) / (upper - lower))
    return {**response, "range": list(scale) if scale else None, "normalized_score": normalized,
            "weight": spec.get("weight"), "minimumScore": spec.get("minimumScore"), "required": spec["required"]}


def _required_status(observation):
    score, minimum = observation["score"], observation["minimumScore"]
    if observation["status"] == "fail" or (minimum is not None and score is not None and score < minimum):
        return "fail"
    if observation["status"] == "pass" and (minimum is None or score is not None):
        return "pass"
    return "unverified"


def decide(specs, findings):
    observations = {}
    if findings.keys() - {spec["name"] for spec in specs}:
        raise ValueError("Finding identifies a grader outside this task")
    for spec in specs:
        name = spec["name"]
        if name in findings:
            saved = findings[name]
            if not isinstance(saved, dict) or not set(RESULT_FIELDS) <= saved.keys():
                raise ValueError(f"Invalid saved result from grader {name}")
            observation = finding(spec, {key: saved[key] for key in RESULT_FIELDS})
            if spec.get("builtin") == "review" and "assessment" in saved:
                observation["assessment"] = saved["assessment"]
        else:
            observation = finding(spec, _result("unverified", "No finding recorded."))
        observations[name] = observation

    required = [item for item in observations.values() if item["required"]]
    statuses = [_required_status(item) for item in required]
    weighted = [item for item in observations.values() if item["weight"] is not None]
    missing_weighted_score = any(item["normalized_score"] is None for item in weighted)
    score = None
    if weighted and not missing_weighted_score:
        weights = [Fraction(item["weight"]) for item in weighted]
        total = sum(weight * Fraction(item["normalized_score"]) for weight, item in zip(weights, weighted, strict=True))
        score = float(total / sum(weights))
    incomplete = ("unverified" in statuses or missing_weighted_score
                  or any(item["minimumScore"] is not None and item["score"] is None for item in required))
    return {"status": combined(statuses) if statuses else "unverified", "score": score,
            "incomplete": incomplete, "findings": observations}


def wallet_finding(spec, product):
    if product is None:
        return finding(spec, _result("unverified", "No Wallet product grade recorded."))
    score = behavior_score({"product": product})
    status = product["status"]
    evidence = (f"{score} of {spec['range'][1]} observed hidden scenarios passed." if score is not None
                else "A complete set of observed hidden scenarios is unavailable.")
    return finding(spec, _result(status, f"Wallet product status is {status}.", score=score, evidence=evidence))


def _review_target(spec, row):
    capture = row["capture"]
    if capture["state"] != "delivered":
        raise ValueError("Independent review requires a frozen candidate")
    target = {"attempt": row.get("id"), "run": row.get("run"), "plan_sha256": row.get("plan_sha256"),
              "revision": capture.get("revision"), "snapshot_sha256": capture.get("snapshot_sha256"),
              "evidence_sha256": row.get("evidence_sha256"), "grader": spec["name"],
              "rubric_sha256": digest(spec["rubric"])}
    if not all(isinstance(value, str) and value.strip() for value in target.values()):
        raise ValueError("Independent review requires an exact attempt and evidence identity")
    return target


def review_template(spec, row):
    return {"target": _review_target(spec, row), "reviewer": "", "independent": False, "judge": None,
            "result": _result("unverified", "No independent assessment recorded.")}


def review_finding(spec, row, form=None):
    if form is None:
        return finding(spec, _result("unverified", "No independent assessment recorded."))
    fields(form, "target", "reviewer", "independent", "judge", "result")
    if form["target"] != _review_target(spec, row):
        raise ValueError("Independent assessment does not identify this exact candidate, evidence and rubric")
    result = finding(spec, form["result"])
    reviewer, independent, judge = form["reviewer"], form["independent"], form["judge"]
    if not isinstance(reviewer, str) or type(independent) is not bool:
        raise ValueError("Invalid reviewer or attestation")
    if result["status"] != "unverified" or result["evidence"].strip() or judge is not None:
        if not reviewer.strip() or not independent:
            raise ValueError("Independent reviewer and attestation required")
    validate_judge(judge)
    return {**result, "assessment": form}


def grade_target(row, specs):
    return {**{key: row[key] for key in ("run", "id", "task", "block", "plan_sha256", "evidence_sha256")},
            "snapshot": row["capture"]["snapshot_sha256"], "revision": row["capture"]["revision"],
            "graders": digest(specs)}


def evaluate(specs, row, forms, human):
    """Reconcile saved deterministic evidence and current independent judgments without regrading."""
    findings = dict(row.get("findings", {}))
    if "grade_target" in row or findings or row.get("product") is not None:
        if row.get("grade_target") != grade_target(row, specs):
            raise ValueError("Grading evidence belongs to another original or rubric")
    expected = {spec["name"] for spec in specs if "python" in spec}
    if findings.keys() - expected:
        raise ValueError("Unexpected external grading evidence")
    release = None
    for spec in specs:
        name = spec["name"]
        if spec.get("builtin") == "review":
            findings[name] = review_finding(spec, row, forms.get(name))
        elif spec.get("builtin") == "wallet":
            findings[name] = wallet_finding(spec, row.get("product"))
            release = assess(row, forms.get(name), human)
    grade = decide(specs, findings)
    if release is not None:
        release = {**release, "status": combined([release["status"], grade["status"]])}
    else:
        status = grade["status"] if row["workflow"]["stop"] == "completed" else "unverified"
        release = {"status": status, "decision": status}
    return {**row, "grade": grade, "release": release}


def unresolved_observation(row):
    """Keep terminal stops in live summaries and withhold unverified deliveries."""
    if row["uncertain"] or row["workflow"]["stop"] == "interrupted" or row["capture"]["state"] == "unverified":
        return True
    completed = row["workflow"]["stop"] == "completed"
    if row["capture"]["state"] != "delivered":
        return completed
    # A descriptive score can be complete without any acceptance gates.
    release = row["release"]
    return row["grade"]["incomplete"] or (completed and "independent" in release and release["status"] == "unverified")
