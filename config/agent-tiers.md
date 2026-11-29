# Agent tiers

[models.json](models.json) is the global project configuration for model selection. Skills refer to roles. Providers map tiers to concrete model identifiers, independently of the client. Resolve both files relative to their real source directory when installed by symlink.

## Select a model

1. Honor an explicit choice for the current request and role. For example, a user can select one model for every role in a benchmark, including the reviewer.
2. Read the selection mode from `defaults.selection`. In `configured` mode, resolve each entry in the skill's `roles` through `defaults`. To customize one role for one skill, set that role directly to a tier. For an explicitly requested specialist review, look up its role in `review_specialists` and use the global reviewer default when the role is absent.
3. In `recommended` mode, use the skill's recommendation for the active provider when its scope fits. If the scope or provider has no recommendation, identify the gap and offer the configured lineup. In `ask` mode, show the configured lineup and any applicable recommendation, then ask once for the whole run.
4. Resolve a tier using the selected provider's map. `session` retains the active coordinator. `inherit` uses the coordinator's effective model for the assigned role. Pass an explicitly selected model to the client when launching a worker. If the coordinator needs to change, use a supported session or launch mechanism and report any limitation. Resolve unavailable selections with the user before substitution.

## Extend the configuration

To add a provider, add a key under `providers` with its supported tier-to-model mappings. A string selects a model ID. When a provider supports an explicit effort setting, the mapping can instead be an object with `model` and `effort`, for example `{"model": "gpt-6-luna", "effort": "medium"}`. Pass the setting only through a client that supports it. To add a skill, add its role-to-default or role-to-tier assignments under `skills`. Keep provider-specific recommendations scoped to evaluated workloads. A new provider can use configured assignments before it has a measured recommendation. The runtime needs access to that provider and its models.

The existing tier names are `frontier`, `advanced`, `standard`, and `lightweight`. Mappings are user choices. Two tiers can point to the same model. Equal tier names across providers do not establish equivalent quality or pricing. For independent reviews, follow the [review rules](../rules/review.md#reviewer-tiers).

To calibrate a recommendation, run the same representative cases on candidate lineups and independently grade the outputs. Compare the full cost of passing runs, including failed attempts and corrections. Record the tested scope and provider when adopting a result. Ordinary runs can use the saved recommendation directly.
