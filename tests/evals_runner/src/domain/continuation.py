"""One initial dispatch for each never-started original in a stopped Wallet block."""

from domain.trials import digest


def _tail(original):
    plan = original["plan"]
    config = plan["config"]
    pending = plan["matrix"][len(original["attempts"]):]
    if (plan["factor"] != "workflow" or config["reporting"]["layout"] != "wallet"
            or config["block"] != "workflows" or config["retry"]["limit"] or "continuation" in plan
            or not original["attempts"] or not pending):
        raise ValueError("Expected an undispatched Wallet workflow tail without retries")
    limits = plan["max_session_calls_per_attempt"]
    calls = [limits[entry["variant"]] for entry in pending]
    tail = {**plan, "continuation": {"run": original["run"], "plan_sha256": plan["plan_sha256"]},
            "matrix": pending, "planned_attempts": len(pending), "max_attempts": len(pending),
            "max_session_calls_including_retries": None if None in calls else sum(calls)}
    del tail["plan_sha256"]
    return {**tail, "plan_sha256": digest(tail)}


def remaining_plan(original, inspected):
    if original["plan"]["plan_sha256"] != inspected["plan_sha256"]:
        raise ValueError("The original workflow and inspected definition differ")
    if original.get("reservations"):
        raise ValueError("The undispatched tail already has a reservation. Reconcile the original journal")
    return _tail(original)


def _receipt(original, followup):
    plan = followup["plan"]
    if followup["mode"] != original["mode"] or plan != _tail(original):
        raise ValueError("The continuation differs from the original mode, inputs or schedule")
    return {"run": followup["run"], "plan_sha256": plan["plan_sha256"]}


def reservation(original, followup, entry):
    receipt = _receipt(original, followup)
    schedule = followup["plan"]["matrix"]
    reserved = original.get("reservations", {})
    index = len(followup["attempts"])
    if (index >= len(schedule) or schedule[index] != entry or
            reserved != {e["id"]: receipt for e in schedule[:index]}):
        raise ValueError("Unexpected or already reserved Wallet original")
    return {**original, "reservations": {**reserved, entry["id"]: receipt}}


def verify_link(original, followup):
    receipt = _receipt(original, followup)
    scheduled = followup["plan"]["matrix"]
    if len(followup["attempts"]) > len(scheduled):
        raise ValueError("Unexpected continuation attempts")
    for row, expected in zip(followup["attempts"], scheduled):
        if (any(row.get(key) != value for key, value in expected.items()) or
                original.get("reservations", {}).get(expected["id"]) != receipt):
            raise ValueError("Missing or mismatched reservation for a Wallet continuation")
