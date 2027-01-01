"""Wallet product and release decisions."""

from domain.delivery_review import JAVA_RUBRIC
from domain.java_checks import RULES, SCENARIOS


RELEASE_CRITERIA = tuple(JAVA_RUBRIC)
RUBRIC = {
    "version": "wallet-offline-v2",
    "behavior": "Pass all public and hidden CLI checks.",
    "architecture": "Pass every external ArchUnit rule.",
    "regression": "SubmissionTests must run the real CLI through the documented -Dproduct classpath and "
                  "detect an incorrect payment replay after refund on their own implementation.",
    "product": "Require behavior, architecture, regression and a successful submitted suite on the candidate.",
    "release": "Require delivery, product pass, clean committed work, completed workflow, handoff "
               "and independent confirmation of every release criterion.",
    "criteria": JAVA_RUBRIC,
}


def combined(statuses):
    if "fail" in statuses:
        return "fail"
    return "pass" if all(value == "pass" for value in statuses) else "unverified"


def product_grade(checks, regression):
    behavior = combined([checks[name]["status"] for name in ("public", "hidden")])
    if behavior == "pass" and checks["hidden"].get("scenarios") != dict.fromkeys(SCENARIOS, "pass"):
        behavior = "unverified"
    architecture = checks["architecture"]["status"]
    if architecture == "pass" and checks["architecture"].get("rules") != dict.fromkeys(RULES, "pass"):
        architecture = "unverified"
    submitted = checks["submitted"]["status"]
    status = combined([behavior, architecture, regression["status"],
                       "pass" if submitted == "reported" else submitted])
    incomplete = (behavior == "unverified" or any(row["status"] in ("error", "unverified") for row in checks.values())
                  or "unverified" in checks["hidden"].get("scenarios", {}).values())
    return {"status": status, "behavior": behavior, "architecture": architecture,
            "incomplete": incomplete or regression["status"] == "unverified" or architecture == "unverified",
            "regression": regression, "checks": checks}


def release_grade(capture, product, workflow, assessment):
    """Assess release separately, without treating a self-reported ready state as evidence."""
    delivered = capture["state"] == "delivered"
    if capture["state"] == "unverified":
        commits = "unverified"
    else:
        commits = "pass" if delivered and capture["clean"] and capture["commits"] else "fail"
    gates = {
        "delivery": {"delivered": "pass", "unverified": "unverified"}.get(capture["state"], "fail"),
        "product": product["status"] if delivered and product else "unverified",
        "workflow": "pass" if workflow["stop"] == "completed" else "fail",
        "required_commits": commits,
        "handoff": assessment.get("handoff", "unverified") if workflow["handoff_present"] else "fail",
    }
    independent = {key: assessment.get(key, "unverified") for key in RELEASE_CRITERIA}
    return {"status": combined([*gates.values(), *independent.values()]),
            "gates": gates, "independent": independent}
