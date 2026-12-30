"""Load evaluation settings and resolve the requested tier grid."""

from domain.model_settings import require_distinct_efforts, tier_settings
from domain.parsing import parse_answer
from infrastructure.artifacts import REPO


def load_config():
    return parse_answer((REPO / "config/models.json").read_text())


def configured_grid(tiers, efforts):
    config = load_config()
    models = {tier: tier_settings(config, tier, "default").model for tier in dict.fromkeys(tiers)}
    sample_tier = next(iter(models))
    # Effort identifiers belong to the provider and client, independently of the tier.
    mapped = {effort: tier_settings(config, sample_tier, effort).effort for effort in dict.fromkeys(efforts)}
    require_distinct_efforts(mapped)
    return models, mapped
