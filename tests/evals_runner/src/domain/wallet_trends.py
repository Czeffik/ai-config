"""Wallet behavior scores, participant prices and token totals per original round."""

from datetime import date
from decimal import Decimal
import re

from domain.java_checks import SCENARIOS
from domain.trials import digest


ARMS = {
    "plain": "Plain Terra", "rules": "Terra + rules", "skills": "Terra + rules + skills",
    "serial": "Terra ×1", "parallel": "Terra ×2", "sol": "Sol ×2", "astra": "Astra ×2",
}


def behavior_score(attempt):
    hidden = (attempt.get("product") or {}).get("checks", {}).get("hidden", {})
    results = hidden.get("scenarios", {})
    if (hidden.get("exit_code") == 10 or hidden.get("status") not in ("pass", "fail") or set(results) != set(SCENARIOS)
            or not set(results.values()) <= {"pass", "fail"}):
        return None
    passed = list(results.values()).count("pass")
    if hidden["total"] != len(SCENARIOS) or hidden["passed"] != passed:
        raise ValueError("Hidden check counts disagree with scenario verdicts")
    return passed


def complete_workflows(workflows, remaining):
    """Match only the undispatched tail. Keep every previously dispatched attempt, even an uncertain stop."""
    plan, followup = workflows["plan"], remaining["plan"]
    pending = plan["matrix"][len(workflows["attempts"]):]
    actual = remaining["attempts"]
    if (remaining["mode"] != "live" or followup["factor"] != "workflow"
            or followup["task_runtime"]["revision"] != plan["task_runtime"]["revision"]
            or not pending or len(pending) != len(actual) or len(actual) != remaining["planned_attempts"]):
        raise ValueError("Expected a complete live block for the undispatched workflows")
    for entry, row in zip(pending, actual, strict=True):
        name = entry["variant"]
        if ("retry_of" in row or (entry["round"], name) != (row["round"], row["variant"])
                or plan["variants"][name] != followup["variants"][name]):
            raise ValueError("Remaining workflow differs from the original schedule or configuration")
    return {**workflows, "attempts": [*workflows["attempts"], *actual],
            "remaining_plan": followup["plan_sha256"], "remaining_arms": [entry["variant"] for entry in pending]}


def _validate_block(block, names, rounds):
    plan = block["plan"]
    if block["mode"] != "live" or set(plan["variants"]) != set(names) or plan["config"]["rounds"] != rounds:
        raise ValueError("Expected the two live Wallet blocks with matching round counts")
    for name in names:
        arm = plan["variants"][name]
        model = {"sol": "gpt-6.2-sol", "astra": "gpt-6.3-astra"}.get(name, "gpt-6.1-terra")
        adapter = name if name in ("plain", "rules", "skills") else "task"
        parallelism = (1 if name == "serial" else 2) if adapter == "task" else None
        if (arm["requested"] != dict(provider="openai", model=model, effort="low", service_tier="default")
                or arm["adapter"] != adapter or arm["parallelism"] != parallelism
                or arm.get("planning_mode", "detailed") != "detailed"):
            raise ValueError("Changed Wallet configuration needs a separate series")
    if block["planned_attempts"] != len(names) * rounds or len(block["attempts"]) != block["planned_attempts"]:
        raise ValueError("Expected every planned original exactly once")


def extend_history(history, workflows, models, measured):
    """Preserve prior rounds and make a repeated draft of the same pair idempotent."""
    plan = workflows["plan"]
    rounds = plan["config"]["rounds"]
    names = list(ARMS)
    _validate_block(workflows, names[:5], rounds)
    _validate_block(models, names[5:], rounds)
    revision = plan["task_runtime"]["revision"]
    if not re.fullmatch("[0-9a-f]{40}", revision) or revision != models["plan"]["task_runtime"]["revision"]:
        raise ValueError("The two Wallet revisions must match")
    rows = {(a["round"], a["variant"]): a for block in (workflows, models) for a in block["attempts"]
            if "retry_of" not in a}
    if set(rows) != {(n, name) for n in range(1, rounds + 1) for name in names}:
        raise ValueError("Missing or repeated original in Wallet comparison")

    shared = plan["shared"]
    pair = digest([workflows["run"], models["run"]])
    points = []
    for n in range(1, rounds + 1):
        arms = {name: rows[n, name] for name in names}
        points.append({
            "date": measured.isoformat(), "revision": revision, "pair": pair, "round": n,
            "grader": plan["grader_sha256"], "prices": plan["price_sha256"],
            "task_calls": shared["budgets"]["task_calls"], "operator": "operator" in shared,
            "skills_plan": shared["approval"]["skills_plan"],
            **({"remaining_plan": workflows["remaining_plan"]} if "remaining_plan" in workflows else {}),
            "scores": {name: behavior_score(a) for name, a in arms.items()},
            "usd": {name: a["usage"]["cost_usd"] for name, a in arms.items()},
            "tokens": {name: a["usage"]["tokens"] if "tokens" not in a["usage"]["partial_fields"] else None
                       for name, a in arms.items()},
        })
    existing = history["rounds"]
    if existing[-rounds:] == points:
        return history
    if existing and (date.fromisoformat(existing[-1]["date"]) > measured
                     or any(item["pair"] == pair for item in existing)):
        raise ValueError("Refusing to append stale or conflicting Wallet results")
    return {"rounds": [*existing, *points]}


def chart_values(rounds, name, metric):
    """A missing observation breaks a line. Zero is a measured value."""
    result = []
    for item in rounds:
        value = item[metric][name]
        if value is not None:
            if metric == "scores" and (type(value) is not int or not 0 <= value <= len(SCENARIOS)):
                raise ValueError("Expected a complete Wallet score or null")
            if metric == "tokens" and (type(value) is not int or value < 0):
                raise ValueError("Expected a nonnegative token count or null")
            if metric == "usd" and not re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", str(value)):
                raise ValueError("Expected a nonnegative decimal price or null")
            value = Decimal(value)
        result.append(value)
    return result
