# Maintain shared model settings

- Keep model IDs, portable effort mappings, defaults, provider overrides and skill role assignments in [models.json](models.json). Keep editing examples in the [configuration guide](README.md) and resolution rules in the [selection guide](agent-tiers.md).
- A good provider override changes only the relevant role or default and keeps other assignments available. Avoid saving a general recommendation from a single result. Record the provider, tested scope and comparison evidence for each recommendation.
- Keep [the schema](models.schema.json) aligned with the file format, including legacy assignments. Check structure with a Draft 2020-12 validator and exercise changed roles and fallbacks with the [offline preview](README.md#check-your-changes-offline) for both providers.
