# Maintain shared model settings

- Keep model IDs, default tiers, provider overrides and skill role assignments in [models.json](models.json). Keep the resolution rules in the [selection guide](agent-tiers.md).
- A good provider override changes only the relevant role or default and keeps other assignments available. Avoid saving a general recommendation from a single result. Record the provider, tested scope and comparison evidence for each recommendation.
- From the checkout root, run `python3 -m json.tool config/models.json` to check JSON syntax. Follow the [offline evaluation checks](../documentation/evaluations.md#run-evaluations) to exercise changed settings. Check the affected roles for both providers, including fallback where an override is absent.
