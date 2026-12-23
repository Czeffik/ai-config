"""Price reconciled usage with its historical short-context rate card."""

from decimal import Decimal

# Standard short-context USD per million uncached input, cached input, and output
# tokens. https://developers.openai.com/api/docs/pricing
# The 2026-11-29 snapshot is extended with GPT-6.3 Astra on 2026-12-13.
RATES = {
    "gpt-6.3-astra": ("8", "0.40", "40"),
    "gpt-6.2-astra": ("8", "0.40", "40"),
    "gpt-6.2-sol": ("2", "0.10", "10"),
    "gpt-6-astra": ("10", "1", "50"),
    "gpt-6.1-terra": ("1", "0.05", "5"),
    "gpt-6-luna": ("0.10", "0.01", "0.50"),
}

TOKEN_TYPES = ("uncached_input", "cached_input", "output")
STANDARD_PRICES = {
    "openai": {
        "basis": "OpenAI Standard short-context API equivalent, 2026-11-29 (GPT-6.3 Astra 2026-12-13)",
        "rates": {model: dict(zip(TOKEN_TYPES, values)) for model, values in RATES.items()},
        "as_of": "2026-12-13",
        "effective_dates": {model: "2026-12-13" if model == "gpt-6.3-astra" else "2026-11-29" for model in RATES},
    }
}


def cost_usd(tokens, rates):
    prices = [Decimal(str(rates[key])) for key in TOKEN_TYPES]
    if any(not rate.is_finite() or rate < 0 for rate in prices):
        raise ValueError("Token prices must be finite and nonnegative")
    return format(sum(rate * tokens[key] for key, rate in zip(TOKEN_TYPES, prices)) / 1_000_000, "f")



def attempt_cost(events, rates):
    """Price a verified single-agent, single-turn trace conservatively at short-context rates."""
    if rates is None or sum(event.get("type") == "turn.completed" for event in events) != 1:
        return None
    if any(event.get("item", {}).get("receiver_thread_ids") for event in events):
        return None
    usage = events[-1].get("usage") or {}
    inputs, cached, outputs = (usage.get(k) for k in ("input_tokens", "cached_input_tokens", "output_tokens"))
    if (any(type(n) is not int or n < 0 for n in (inputs, cached, outputs))
            or not cached <= inputs <= 100_000 or usage.get("cache_write_input_tokens", 0) != 0):
        return None
    counts = {"uncached_input": inputs - cached, "cached_input": cached, "output": outputs}
    return Decimal(cost_usd(counts, rates))
