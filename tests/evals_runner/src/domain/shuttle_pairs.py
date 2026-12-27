"""Common observation ledger for the paired Shuttle experiment."""
from decimal import Decimal
import re

from domain.pricing import STANDARD_PRICES, cost_usd

PLANNING = ("coordinator", "planner", "plan-review")
EXECUTION = ("implementer", "fixer", "card-review", "final-review", "conflict")
COUNTERS = ("input", "cached", "output", "reasoning")
METRICS = (*COUNTERS, "agent_seconds", "estimated_usd", "charge_usd", "subscription_units")


def requested(team, arm):
    roles = PLANNING + EXECUTION
    if arm == "before":
        roles += ("execution-coordinator",)
    return {role: team["planner" if role == "planner" else "other_model_roles"] for role in roles}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def quantity(number):
    require(type(number) is int and number >= 0, "Invalid counter or duration")
    return number


def amount(value):
    if value is None:
        return None
    require(isinstance(value, str) and re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", value), "Invalid amount")
    return Decimal(value)


def total(values):
    return sum(values) if values and None not in values else None


def price(response, model):
    inputs, cached, outputs = [quantity(response[name]) for name in COUNTERS[:3]]
    require(cached <= inputs, "Cached input exceeds total input")
    if response.get("reasoning") is not None:
        require(quantity(response["reasoning"]) <= outputs, "Reasoning exceeds output")
    writes = response.get("cache_write")
    if writes is None or quantity(writes):
        return None
    rates = STANDARD_PRICES["openai"]["rates"][model]
    if inputs > 272_000:
        rates = {key: Decimal(rate) * (Decimal("1.5") if key == "output" else 2)
                 for key, rate in rates.items()}
    return Decimal(cost_usd(dict(uncached_input=inputs - cached, cached_input=cached, output=outputs), rates))


def claim(value, seen):
    require(isinstance(value, str) and value.strip() and value not in seen, "Missing or reused identity")
    seen.add(value)


def measure(row, expected, responses):
    role = row["role"]
    require(role in expected and row["observed"] == expected[role], "Unverified model, effort or role")
    require(type(row["complete"]) is bool, "Invalid reconciliation state")
    records = row["responses"]
    prices = []
    for record in records:
        claim(record["id"], responses)
        prices.append(price(record, expected[role]["model"]))
    metrics = {key: total([record.get(key) for record in records]) for key in COUNTERS}
    return dict(metrics, agent_seconds=quantity(row["seconds"]), estimated_usd=total(prices),
                charge_usd=amount(row.get("charge_usd")), subscription_units=amount(row.get("subscription_units")),
                role=role, complete=row["complete"], observed=expected[role])


def aggregate(rows, closed):
    certain = closed and all(row["complete"] for row in rows)
    return {"sessions": len(rows) if closed else None,
            **{key: total([row[key] for row in rows]) if certain else None for key in METRICS}}


def account(expected, sessions, closed):
    require(type(closed) is bool, "Invalid inventory state")
    threads, attempts, responses = {}, set(), set()
    observed = []
    for row in sessions:
        if row["id"] in threads:
            require(threads[row["id"]] == row, "Disputed session claim")
            continue
        require(isinstance(row["id"], str) and row["id"].strip(), "Missing session")
        threads[row["id"]] = row
        claim(row["attempt"], attempts)
        observed.append(measure(row, expected, responses))
    planning = [row for row in observed if row["role"] in PLANNING]
    execution = [row for row in observed if row["role"] not in PLANNING]
    verified = [row for row in observed if row["complete"]]
    partial = {key: total([row[key] for row in verified if row[key] is not None]) for key in METRICS}
    return {"sessions": observed, "team": aggregate(observed, closed),
            "planning": aggregate(planning, closed), "execution": aggregate(execution, closed),
            "verified_partial": dict(partial, sessions=len(verified))}


def compare(pairs):
    eligible = [(a, b) for a, b in pairs if a is not None and b is not None and a > 0]
    before = sum(a for a, _ in eligible)
    difference = before - sum(b for _, b in eligible)
    return {"matched": len(eligible), "difference": difference if eligible else None,
            "percent": Decimal(100) * difference / before if eligible else None}


def pair_results(runs):
    indexed = {(row["team"], row["arm"]): row for row in runs}
    teams = sorted({row["team"] for row in runs})
    metrics = ("estimated_usd", "charge_usd", "active_seconds", "elapsed_seconds", "human_actions",
               "planning_usd", "execution_usd", "waiting_seconds", "input", "output", "cached", "reasoning", "agent_seconds", "sessions", "fixes")

    def values(team, field):
        rows = [indexed[team, arm] for arm in ("before", "after")]
        if not all(row["eligible"] for row in rows):
            return None, None
        return tuple(row.get(field, row["team_usage"].get(field)) for row in rows)

    return {"pairs": {team: {key: compare([values(team, key)]) for key in metrics} for team in teams},
            "aggregate": {key: compare([values(team, key) for team in teams]) for key in metrics}}


def summarize(row, ledger, sessions, quality):
    state = ledger.get("state", "unmeasured")
    require(state in ("unmeasured", "partial", "failed", "ready", "accepted"), "Invalid state")
    closed = ledger.get("closed", False)
    usage = account(row["requested"], sessions, closed)
    elapsed, waiting, active = None, None, None
    if "elapsed_seconds" in ledger:
        elapsed = quantity(ledger["elapsed_seconds"])
        if "waiting_seconds" in ledger:
            waiting = quantity(ledger["waiting_seconds"])
            require(waiting <= elapsed, "Human wait exceeds elapsed time")
            active = elapsed - waiting
    if state in ("ready", "accepted"):
        required = {*PLANNING, "implementer", "card-review", "final-review"}
        if row["arm"] == "before":
            required.add("execution-coordinator")
        require(required <= {s["role"] for s in sessions}, "Missing participating role")
    eligible = (state in ("ready", "accepted") and quality.get("passed") is True
                and closed and usage["team"]["input"] is not None and usage["team"]["output"] is not None)
    return dict(row, state=state, eligible=eligible, quality=quality, elapsed_seconds=elapsed,
                waiting_seconds=waiting, active_seconds=active,
                fixes=quantity(ledger["fixes"]) if "fixes" in ledger else None,
                human_actions=quantity(ledger["human_actions"]) if "human_actions" in ledger else None,
                observed=usage["sessions"] or None, team_usage=usage["team"],
                planning=usage["planning"], planning_usd=usage["planning"]["estimated_usd"],
                execution=usage["execution"], execution_usd=usage["execution"]["estimated_usd"],
                verified_partial=usage["verified_partial"])


def scenario(runs, execution, reviewer, cold=False):
    """Reuse observed Java volumes for sensitivity analysis only."""
    def estimate(usage, model):
        if cold:
            usage = dict(usage, cached_input=0, uncached_input=usage["uncached_input"] + usage["cached_input"])
        return Decimal(cost_usd(usage, STANDARD_PRICES["openai"]["rates"][model]))

    costs = []
    for row in runs:
        other = row["requested"]["coordinator"]["model"]
        planner = row["requested"]["planner"]["model"]
        costs.append(estimate(execution, other) + 2 * estimate(reviewer, other) + estimate(reviewer, planner))
    return dict(batch_usd=sum(costs), by_position_usd=costs)
