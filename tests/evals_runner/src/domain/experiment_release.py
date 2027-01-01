"""Bind external release decisions to one frozen delivery and its independent evidence."""

from domain.comparison import RELEASE_CRITERIA, RUBRIC, combined, release_grade
from domain.delivery_review import validate_review_form
from domain.experiment import fields
from domain.grading import criterion_score
from domain.trials import digest


def target(row):
    return {"attempt": row["id"], "run": row["run"], "plan_sha256": row["plan_sha256"],
            "snapshot_sha256": row["capture"]["snapshot_sha256"], "revision": row["capture"]["revision"],
            "rubric_sha256": digest(RUBRIC), "evidence_sha256": row["evidence_sha256"]}


def validate_judge(judge):
    if judge is not None:
        fields(judge, "model", "prompt", "version", "settings")
        if (not all(isinstance(judge[key], str) and judge[key].strip() for key in ("model", "prompt", "version"))
                or not isinstance(judge["settings"], dict)):
            raise ValueError("Model judgments require a model, prompt, version and available settings")


def review_template(row):
    binding = target(row)
    criteria = {name: {"status": "unverified", "evidence": ""} for name in (*RELEASE_CRITERIA, "decision")}
    return {"target": binding, "reviewer": "", "independent": False, "judge": None, "criteria": criteria,
            "human": {"name": "", "status": "unverified", "evidence": ""}}


def assess(row, form, require_human):
    judgments = {}
    human = {"status": "unverified", "evidence": ""}
    if form is not None:
        fields(form, "target", "reviewer", "independent", "criteria", "human", "judge")
        validate_judge(form["judge"])
        if form["judge"] is not None and not (
                isinstance(form["reviewer"], str) and form["reviewer"].strip() and form["independent"]):
            raise ValueError("Independent reviewer and attestation required")
        if row["capture"]["state"] != "delivered" or form["target"] != target(row):
            raise ValueError("Independent assessment does not identify this exact candidate and evidence")
        criteria = {**RUBRIC["criteria"], "decision": RUBRIC["release"]}
        review = {k: form[k] for k in ("reviewer", "independent", "criteria")}
        if not isinstance(review["criteria"], dict):
            raise ValueError("Expected independent judgments by criterion")
        for item in review["criteria"].values():
            fields(item, "status", "evidence")
        review.update(candidate=digest(form["target"]), revision=form["target"]["revision"])
        judgments = validate_review_form(review, digest(target(row)), row["capture"]["revision"], criteria, row["id"])
        fields(form["human"], "name", "status", "evidence")
        human = criterion_score("human", form, row["id"])
        name = form["human"]["name"]
        if not isinstance(name, str) or (human["status"] != "unverified" and not name.strip()):
            raise ValueError("Name the human responsible for sign-off")
    scores = {name: entry["status"] for name, entry in judgments.items()}
    release = release_grade(row["capture"], row["product"], row["workflow"], scores)
    decision = scores.get("decision", "unverified")
    gates = [release["status"], decision]
    if require_human:
        gates.append(human["status"])
    return {**release, "status": combined(gates), "decision": decision, "human": human["status"],
            "human_required": require_human, "assessment": form}
