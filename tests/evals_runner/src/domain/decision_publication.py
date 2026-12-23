"""Validate settings and normalize usage for public decision measurements."""

from datetime import date
from decimal import Decimal
import re

from domain.benchmark import PASS_MARK
from domain.measurements import Observation
from domain.metric_fields import TOKEN_CATEGORIES, freeze_metrics
from domain.pricing import TOKEN_TYPES
from domain.trials import digest


TIERS = ("lightweight", "standard", "advanced", "frontier")
EFFORTS = ("low", "medium", "high")
RUBRIC = "decision-v1"


def _client_id(version):
    if re.fullmatch(r"codex-cli [0-9]+(?:\.[0-9]+)+(?:-[a-z0-9.-]+)?", version):
        return version.replace(" ", ":")
    return "codex-cli:" + digest(version)


def _setting(batch, tier, portable_effort):
    model = batch["model"]
    requested = batch["effort"] or "default"
    portable = portable_effort or batch.get("portable_effort") or requested
    tier = tier or batch.get("tier") or "standard"
    order = None
    if tier in TIERS and portable in EFFORTS:
        order = TIERS.index(tier) * len(EFFORTS) + EFFORTS.index(portable)
    return f"{tier}:{portable}", order, tier, (("coordinator", model, requested),)


def validate_setting(model, effort):
    """Fail before dispatch when requested assignment IDs cannot be published."""
    try:
        freeze_metrics({"requested_model": model, "requested_effort": effort or "default"})
    except ValueError:
        raise ValueError("Model or effort ID cannot be represented in a public decision measurement") from None


def pricing_identity(prices):
    """Distinguish tariffs with the same label while keeping filters comparable."""
    return digest([prices["basis"], prices["rates"], prices.get("as_of"), prices.get("effective_dates")])


def _price_date(value):
    try:
        return date.fromisoformat(value).isoformat()
    except (TypeError, ValueError):
        return None


def _rates(prices, model):
    rates = prices["rates"].get(model)
    if rates is None:
        return {}, None, []
    as_of = _price_date(prices.get("as_of"))
    if not as_of and "as_of" not in prices:
        dates = re.findall(r"\b\d{4}-\d{2}-\d{2}\b", prices["basis"])
        if len(dates) == 1:
            as_of = _price_date(dates[0])
    terms = {"price_basis": prices.get("publication_basis") or pricing_identity(prices),
             "price_kind": "estimated", "price_date": as_of}
    effective = _price_date(prices.get("effective_dates", {}).get(model))
    rate = {"model": model, "provider": "openai", "price_basis": terms["price_basis"],
            "price_date": effective, "rates_usd_per_million": {key: rates[key] for key in TOKEN_TYPES}}
    return terms, rates, [rate]


def _usage(events):
    turns = [event for event in events if event.get("type") == "turn.completed"]
    if (len(turns) != 1
            or any((event.get("item") or {}).get("receiver_thread_ids") for event in events)):
        return {}
    raw = turns[0].get("usage") or {}
    if not isinstance(raw, dict):
        return {}
    counters = {field: raw[field] for field in TOKEN_CATEGORIES.split()
                if type(raw.get(field)) is int and raw[field] >= 0}
    inputs = counters.get("input_tokens")
    cached = counters.get("cached_input_tokens")
    if inputs is not None and cached is not None and cached <= inputs:
        counters["uncached_input_tokens"] = inputs - cached
    return counters


def _unknown_part(uid, attempt):
    return {"id": digest([uid, attempt]), "usage_observed": False}


def _total_usage(parts):
    confirmed = sum("attempt_id" in part for part in parts)
    totals = {"expected_segments": len(parts)}
    # Count confirmed receipts. A launch marker alone leaves the count unknown.
    if confirmed:
        totals.update(attempts=confirmed, retries=max(0, confirmed - 1))
    for field in ("tokens", "failures", "seconds", "participant_seconds"):
        if parts and all(field in part for part in parts):
            if field in ("seconds", "participant_seconds"):
                totals[field] = sum(Decimal(str(part[field])) for part in parts)
            else:
                totals[field] = sum(part[field] for part in parts)
    if parts:
        known = [part.get("usage", {}) for part in parts]
        categories = set.intersection(*(set(usage) for usage in known))
        if categories:
            totals["usage"] = {key: sum(usage[key] for usage in known) for key in categories}
    return totals


def observation(case, condition, input_hash, batch, setting, uid, terms, rate_details, parts,
                result, loaded, retryable):
    """Apply publication rules to collected receipts and grading evidence."""
    variant, order, tier, team = setting
    task = f"{case.suite}/{case.name}"
    grader_hash = digest([RUBRIC, PASS_MARK, case.checks])
    metrics = {"scope": "attempt", "suite": case.suite, "tier": tier, "rubric": RUBRIC,
               "input_hash": input_hash, "grader_hash": grader_hash, "provenance": "decision-runner",
               "requested_model": team[0][1], "requested_effort": team[0][2], "segments": parts}
    if rate_details:
        metrics["rates"] = rate_details
    status, score, critical, usd = "interrupted", None, None, None
    if result is not None:
        part = parts[-1]
        status = result["status"]
        if status in ("pass", "fail"):
            checks = [{"id": f"check-{number}", "status": check["status"], "critical": check["critical"],
                       "weight": check["weight"]}
                      for number, check in enumerate(result["checks"], 1)]
            score = Decimal(result["score"])
            critical = sum(check["critical"] and check["status"] == "fail" for check in checks)
            metrics.update(checks=checks, loaded=loaded, observed_model=part["observed_model"],
                           observed_effort=part["observed_effort"],
                           coverage={"checked": len(checks), "total": len(checks),
                                     "passed": sum(check["status"] == "pass" for check in checks)})
            if len(parts) == 1:
                usd = part.get("usd")
                if usd is not None:
                    metrics.update(terms)
        elif retryable:
            # The next valid attempt may add evidence, but an archived receipt retains its usage.
            status = "interrupted"
    verified = status in ("pass", "fail")
    if verified or not retryable:
        metrics.update(_total_usage(parts))
    match_inputs = [input_hash, grader_hash]
    if order is None:
        # Settings outside the declared grid support repeat deltas only.
        match_inputs.extend((variant, team))
        order = 0
    return Observation(uid=uid, at=batch["utc"], kind="decision", task=task, condition=condition,
                       revision=batch["revision"], match=digest(match_inputs),
                       variant=variant, order=order, team=team, client=_client_id(batch["client"]),
                       provider="openai", status=status, usd=usd, basis=terms["price_basis"] if usd is not None else None,
                       score=score, accepted=None, critical=critical, verified=verified,
                       details=freeze_metrics(metrics))
