"""Derive publication attributes and checks from collected evidence."""

from datetime import date
from decimal import Decimal
import hashlib
import json
import re

from domain.decision_publication import pricing_identity
from domain.delivery_review import process_criteria

TOKENS = ("uncached_input", "cached_input", "output")


def evidence_digest(value):
    canonical = json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(canonical.encode()).hexdigest()


def client_version(raw, kind):
    match = re.search(r"(?<![\w.])[0-9]+(?:\.[0-9]+){1,3}(?:-[0-9A-Za-z][0-9A-Za-z.-]{0,40})?(?![\w.])", raw or "")
    prefix = "codex-cli" if kind == "codex" else "claude-code"
    return f"{prefix}-{match[0]}" if match else prefix


def _date(value):
    try:
        return date.fromisoformat(value).isoformat()
    except (TypeError, ValueError):
        return None


def _price(accounting, kind="estimated"):
    description = accounting.get("price_basis")
    price = {"price_kind": kind}
    if not description:
        return {}, None
    card = accounting.get("price_card") or {}
    terms = accounting.get("reported_model_usage") or {}
    if kind == "reported" and terms:
        price["price_basis"] = evidence_digest([description, sorted({entry["costBasis"] for entry in terms.values()
                                                                     if "costBasis" in entry})])
    elif card:
        price["price_basis"] = card.get("publication_basis") or pricing_identity(card)
    else:
        price["price_basis"] = evidence_digest([description, accounting.get("rates_usd_per_million")])
    dates = re.findall(r"\b\d{4}-\d{2}-\d{2}\b", description)
    price_date = _date(card.get("as_of", dates[0] if len(dates) == 1 else None))
    if price_date:
        price["price_date"] = price_date
    return price, f"{kind}:{price['price_basis']}"


def _role(path):
    name = path.removeprefix("/root/").replace("-", "_")
    if name in {"root", "coordinator"}:
        return "coordinator"
    role = re.sub(r"_?[0-9]+$", "", name)
    return role if role in {"implementer", "reviewer", "researcher", "source_reviewer"} else "other"


def _actor(row, uid, team, price, index, *, role=None):
    name = row["role"]
    role = role or _role(name)
    requested = team.get(role)
    actor = {
        "agent_id": evidence_digest([uid, name, index]),
        "role": role,
        "observed_provider": row.get("actual_provider"),
        "observed_model": row.get("actual_model"),
        "observed_effort": row.get("effort"),
    }
    if requested:
        actor.update(requested_model=requested[0], requested_effort=requested[1])
    usage = {key: row[key] for key in TOKENS if row.get(key) is not None}
    usage.update(row.get("observed_tokens") or {})
    if usage:
        actor.update(usage=usage, responses=row.get("responses"))
    if row.get("usd") is not None:
        actor.update(price, usd=row["usd"])
    return actor


def _delivery_checks(result, project):
    checks = []
    for key, check in sorted(result["checks"].items()):
        entry = {"id": key, "status": check["status"], "scope": "automated"}
        entry.update({field: check[field] for field in ("passed", "total", "critical") if field in check})
        if "log" in check:
            entry["evidence_hash"] = result["hashes"][check["log"]]
        checks.append(entry)
        for rule, status in sorted(check.get("rules", {}).items()):
            checks.append({"id": rule, "status": status, "scope": "architecture"})
    diagnostics = process_criteria(project)
    criteria = []
    for key, check in sorted(result["review"].items()):
        criteria.append({"id": key, "status": check["status"],
                         "scope": "process" if key in diagnostics else "independent"})
    coverage = {"total": len(criteria), "passed": sum(c["status"] == "pass" for c in criteria),
                "checked": sum(c["status"] in {"pass", "fail"} for c in criteria)}
    return checks + criteria, coverage


def accounting_metrics(usage, uid, team, kind="estimated", reported_model_costs=None):
    price, basis = _price(usage, kind)
    cost = usage.get("cost_usd")
    metrics = {key: usage[key] for key in ("seconds", "tokens") if usage.get(key) is not None}
    if cost is not None:
        if basis is None:
            raise ValueError("An observed cost requires its price basis")
        metrics.update(price)
    roles = usage.get("roles") or []
    if roles:
        metrics["agents"] = [_actor(row, uid, team, price, index) for index, row in enumerate(roles)]
    rates = usage.get("rates_usd_per_million") or {}
    if rates and price:
        records = []
        card = usage.get("price_card") or {}
        effective_dates = card.get("effective_dates", {})
        default_date = None if "effective_dates" in card else price.get("price_date")
        for model, rates_per_million in sorted(rates.items()):
            rate = {"model": model, "rates_usd_per_million": rates_per_million, "price_basis": price["price_basis"]}
            effective_date = _date(effective_dates.get(model, default_date))
            if effective_date:
                rate["price_date"] = effective_date
            records.append(rate)
        metrics["rates"] = records
    if kind == "reported":
        model_costs = reported_model_costs(usage.get("reported_model_usage") or {})
        if model_costs:
            metrics["model_costs"] = model_costs
    comparable = cost is not None and (kind != "reported" or price.get("price_date"))
    return metrics, Decimal(str(cost)) if cost is not None else None, basis if comparable else None



def delivery_comparison(batch, variant):
    treatment = variant if variant in ("A", "B") else "team"
    protocol = batch.get("input_protocol", {}).get(treatment)
    starter = batch.get("expected_starter", batch.get("starter"))
    return starter, protocol, treatment


def delivery_match(batch, project, starter, mapped, treatment, protocol, rubric_hash):
    return evidence_digest([project, starter, batch["acceptance"], batch["image"],
                             batch.get("archunit"), rubric_hash, mapped, treatment,
                             protocol or batch["revision"]])


def with_matching_price_card(usage, prices):
    return {**usage, "price_card": prices} if usage.get("price_basis") == prices["basis"] else usage
