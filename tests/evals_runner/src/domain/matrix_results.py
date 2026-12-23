"""Summarize measured trials and select eligible comparison candidates."""

from statistics import mean


def summarize(attempts):
    passed = sum(a["status"] == "pass" for a in attempts)
    usd = sum(a["usd"] for a in attempts) if all(a["usd"] is not None for a in attempts) else None
    tokens = sum(a["tokens"] for a in attempts) if all(a["tokens"] is not None for a in attempts) else None
    missed = sum(c["critical"] and c["status"] == "fail" for a in attempts for c in a["checks"])
    return {"score": mean(a["score"] for a in attempts), "passed": passed, "count": len(attempts),
            "critical": missed, "reads": sum(a["loaded"] is True for a in attempts),
            "seconds": sum(a["seconds"] for a in attempts), "tokens": tokens, "usd": usd,
            "per_pass": usd / passed if passed and usd is not None else None}


def has_repeated_settings(results):
    return len({(r["model"], r["effort"]) for r in results}) != len(results)


def candidates(results):
    """Only highlight fully accepted options within a completely priced comparison."""
    if len(results) < 2 or has_repeated_settings(results) or any(r["usd"] is None for r in results):
        return []
    accepted = [r for r in results if r["passed"] == r["count"]]
    if not accepted:
        return []
    best = min((-r["score"], r["usd"]) for r in accepted)
    return [r for r in accepted if (-r["score"], r["usd"]) == best]
