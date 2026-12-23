"""Check input comparability and estimate observed cost differences."""

from collections import defaultdict


def comparable_inputs(trials):
    # The recommendation is varied by editing models.json in the participant checkout.
    shared_configs = {t.get("paired_config_sha256") for t in trials}
    if len(shared_configs) != 1 or not all(shared_configs):
        return False
    originals = defaultdict(set)
    for trial in trials:
        originals[trial["summary"]["recommendation"]].add(trial.get("input_sha256", {}).get("config/models.json"))
    if any(len(digests) != 1 or not all(digests) for digests in originals.values()):
        return False
    fingerprints = [{k: v for k, v in t.get("input_sha256", {}).items() if k != "config/models.json"}
                    for t in trials]
    first = fingerprints[0]
    return ("prompt.txt" in first and any(k.startswith("sources/") for k in first)
            and all(other == first for other in fingerprints[1:]))


def cost_change(trials, with_cost, without_cost):
    if with_cost is None or not without_cost:
        return None
    bases = {trial["summary"]["price_basis"] for trial in trials}
    if len(bases) != 1 or None in bases or not comparable_inputs(trials):
        return None
    return f"{(with_cost - without_cost) * 100 / without_cost:+.1f}%"
