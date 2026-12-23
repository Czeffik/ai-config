"""Access the repository model resolver from evaluation entry points."""

import sys

from artifacts import REPO
from fact_checks import parse_answer

sys.path.insert(0, str(REPO))
from config import model_selection as selection


def load_config():
    return parse_answer((REPO / "config/models.json").read_text())


def tier_settings(config, tier, effort=None):
    result = selection.resolve_tier(selection.TierSelection(config, "openai", tier, client="codex", effort=effort))
    if isinstance(result, selection.SelectionRejected):
        raise ValueError(result.message)
    return result


def require_distinct_efforts(mapped):
    if len(set(mapped.values())) != len(mapped):
        raise ValueError("Selected effort levels must map to distinct Codex efforts")


def configured_grid(tiers, efforts):
    config = load_config()
    models = {tier: tier_settings(config, tier, "default").model for tier in dict.fromkeys(tiers)}
    sample_tier = next(iter(models))
    # Effort identifiers belong to the provider and client, independently of the tier.
    mapped = {effort: tier_settings(config, sample_tier, effort).effort for effort in dict.fromkeys(efforts)}
    require_distinct_efforts(mapped)
    return models, mapped
