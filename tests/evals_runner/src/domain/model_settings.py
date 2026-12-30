"""Resolve model and effort settings from the supplied evaluation configuration."""

from domain.decision_publication import TIERS
import domain.model_selection as selection


def tier_settings(config, tier, effort=None):
    result = selection.resolve_tier(selection.TierSelection(config, "openai", tier, client="codex", effort=effort))
    if isinstance(result, selection.SelectionRejected):
        raise ValueError(result.message)
    return result


def standard_settings(config, *, model, effort):
    requested = effort or ("low" if model else None)
    standard = tier_settings(config, "standard", requested)
    if standard.portable_effort is None:
        return tier_settings(config, "standard", "low")
    return standard


def model_tier(config, model, standard_model):
    if model == standard_model:
        return "standard"
    matches = [
        tier for tier in TIERS if tier in config["providers"]["openai"]
        and tier_settings(config, tier, "default").model == model
    ]
    return matches[0] if len(matches) == 1 else "custom"


def require_distinct_efforts(mapped):
    if len(set(mapped.values())) != len(mapped):
        raise ValueError("Selected effort levels must map to distinct Codex efforts")
