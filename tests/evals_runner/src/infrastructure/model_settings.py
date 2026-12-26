"""Resolve evaluation settings with the frozen Python role resolver."""

from infrastructure.artifacts import REPO
from infrastructure.legacy_runtime import load_module
from domain.parsing import parse_answer
from domain.model_settings import require_distinct_efforts

selection = load_module("legacy_model_selection", "config/model_selection.py")


def load_config():
    return parse_answer((REPO / "config/models.json").read_text())


def tier_settings(config, tier, effort=None):
    result = selection.resolve_tier(selection.TierSelection(config, "openai", tier, client="codex", effort=effort))
    if isinstance(result, selection.SelectionRejected):
        raise ValueError(result.message)
    return result


def configured_grid(tiers, efforts):
    config = load_config()
    models = {tier: tier_settings(config, tier, "default").model for tier in dict.fromkeys(tiers)}
    sample_tier = next(iter(models))
    # Effort identifiers belong to the provider and client, independently of the tier.
    mapped = {effort: tier_settings(config, sample_tier, effort).effort for effort in dict.fromkeys(efforts)}
    require_distinct_efforts(mapped)
    return models, mapped
