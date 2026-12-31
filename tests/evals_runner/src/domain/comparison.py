"""Wallet comparison decisions. Workflow identities are never product grading inputs."""

from decimal import Decimal
import re

from domain.delivery_review import process_criteria, rubric
from domain.java_checks import RULES, SCENARIOS as HIDDEN_SCENARIOS
from domain.trials import digest


SCENARIOS = ("reference", "starter", "known-bad", "weak-tests", "tampered", "timeout", "no-output")
RELEASE_CRITERIA = tuple(key for key in rubric("java") if key not in process_criteria("java"))
RUBRIC = {
    "version": "wallet-offline-v2",
    "behavior": "Pass all public and hidden CLI checks.",
    "architecture": "Pass every external ArchUnit rule.",
    "regression": "SubmissionTests must run the real CLI through the documented -Dproduct classpath and "
                  "detect an incorrect payment replay after refund on their own implementation.",
    "product": "Require behavior, architecture, regression and a successful submitted suite on the candidate.",
    "release": "Require delivery, product pass, clean committed work, completed workflow, handoff "
               "and independent confirmation of every release criterion.",
    "criteria": {name: rubric("java")[name] for name in RELEASE_CRITERIA},
}


def validate_plan(plan, trusted):
    """Only the order, labels, selected offline variants and scripts are caller-controlled."""
    if set(plan) != set(trusted) or any(digest(plan[key]) != digest(trusted[key])
                                        for key in trusted if key != "attempts"):
        raise ValueError("Shared inputs or variant definitions drifted from the local comparison plan")
    attempts = plan["attempts"]
    if not isinstance(attempts, list) or not attempts:
        raise ValueError("Select at least one offline attempt")
    labels = set()
    for index, row in enumerate(attempts):
        if not isinstance(row, dict) or set(row) - {"retry_of"} != {"label", "variant", "scenario", "committed"}:
            raise ValueError("Unexpected offline attempt fields")
        label = row["label"]
        if not isinstance(label, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", label) or label in labels:
            raise ValueError("Expected distinct short attempt labels")
        labels.add(label)
        if not isinstance(row["variant"], str) or row["variant"] not in trusted["variants"]:
            raise ValueError("Unknown offline variant")
        if row["scenario"] not in SCENARIOS or type(row["committed"]) is not bool:
            raise ValueError("Invalid fixture scenario or commit selection")
        if row["committed"] and row["scenario"] in ("timeout", "starter", "no-output"):
            raise ValueError("This scenario has no commit")
        if "retry_of" in row:
            prior = row["retry_of"]
            if (type(prior) is not int or not 1 <= prior <= index
                    or attempts[prior - 1]["variant"] != row["variant"]):
                raise ValueError("Retry must identify a previous attempt of this variant")


def combined(statuses):
    if "fail" in statuses:
        return "fail"
    return "pass" if all(value == "pass" for value in statuses) else "unverified"


def product_grade(checks, regression):
    behavior = combined([checks[name]["status"] for name in ("public", "hidden")])
    if behavior == "pass" and checks["hidden"].get("scenarios") != dict.fromkeys(HIDDEN_SCENARIOS, "pass"):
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


def totals(attempts):
    accepted = sum(row["release"]["status"] == "pass" for row in attempts)
    usage = [row["usage"] for row in attempts]
    bases = {item["price_basis"] for item in usage}
    complete = (len(bases) == 1 and None not in bases and
                all(item["tokens"] is not None and item["cost_usd"] is not None for item in usage))
    cost = sum(Decimal(item["cost_usd"]) for item in usage) if complete else None
    return {
        "attempts": len(attempts), "accepted": accepted,
        "incomplete_grades": sum(bool(row.get("product") and row["product"]["incomplete"]) for row in attempts),
        "stopped": sum(row["workflow"]["stop"] != "completed" for row in attempts),
        "retries": sum("retry_of" in row for row in attempts),
        "missing_usage": sum(item["tokens"] is None for item in usage),
        "cost_usd": format(cost, "f") if complete else None,
        "cost_per_accepted_usd": format(cost / accepted, "f") if complete and accepted else None,
    }
