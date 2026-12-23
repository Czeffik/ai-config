"""Validate price cards used to compare measurements."""

from decimal import InvalidOperation
from domain.benchmark import nonempty
from domain.decision_publication import pricing_identity
from domain.pricing import TOKEN_TYPES, cost_usd


def price_card(prices, models, prior_basis=None):
    card = prices.get("openai")
    if not isinstance(card, dict) or not nonempty(card.get("basis")) or not isinstance(card.get("rates"), dict):
        raise ValueError("Supply the OpenAI price basis and rates per million tokens")
    rates = {}
    for model in models:
        if model in card["rates"]:
            rates[model] = card["rates"][model]
            # Reject malformed tariffs before any paid calls, but allow genuinely unpriced models.
            try:
                cost_usd(dict.fromkeys(TOKEN_TYPES, 0), rates[model])
            except (InvalidOperation, KeyError, TypeError, ValueError) as error:
                raise ValueError(f"Invalid rates for {model}") from error
    dates = card.get("effective_dates", {})
    if not isinstance(dates, dict):
        raise ValueError("Invalid price effective-date inventory")
    metadata = {key: card[key] for key in ("as_of", "effective_dates") if key in card}
    return {"basis": card["basis"], "rates": rates,
            "publication_basis": prior_basis or pricing_identity(card), **metadata}
