"""Price reconciled usage with the selected experiment's rate card."""

from decimal import Decimal


MODELS = ("gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6-astra", "gpt-6.1-terra", "gpt-6-luna")
TOKEN_TYPES = ("uncached_input", "cached_input", "output")


def cost_usd(tokens, rates):
    prices = [Decimal(str(rates[key])) for key in TOKEN_TYPES]
    if any(not rate.is_finite() or rate < 0 for rate in prices):
        raise ValueError("Token prices must be finite and nonnegative")
    return format(sum(rate * tokens[key] for key, rate in zip(TOKEN_TYPES, prices)) / 1_000_000, "f")
