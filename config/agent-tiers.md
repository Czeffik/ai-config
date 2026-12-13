# Agent tiers

Follow symlinks to read [models.json](models.json) beside this file. Honor explicit user choices for the roles they cover.

## Select a model

For a single OpenAI agent evaluating plans, designs or evidence against supplied requirements, recommend the `standard` tier with the shared rules and applicable skill. This preference leaves session settings and team assignments in place.

For remaining skill roles, follow `defaults.selection`.

- `configured` — Resolve each entry in `skills.<skill>.roles` as a tier or a key in `defaults`.
- `recommended` — Use the skill's saved recommendation when provider and scope match. Otherwise explain the gap and offer the configured team.
- `ask` — Present the configured team and any matching recommendation. Ask once for the whole run.

For [independent reviews](../rules/review.md#reviewer-tiers), use `defaults.reviewer` unless overridden. Requested specialists use `review_specialists.<role>` or, if absent, `defaults.reviewer`.

In `research-topic`, use `researcher` for any research assignment. In older role maps and recommendations, read `language_researcher` only when `researcher` is absent from that map.

## Launch agents

- `session` keeps the current coordinator. `inherit` uses the coordinator's effective model.
- Look up tiers in `providers.<provider>`. Each value is a model ID or an object with `model` and `effort`. Set effort only if supported by both provider and client.
- Pass selected models explicitly when launching workers. Switch coordinators through a supported session or launch mechanism. Report unavailable choices and agree on substitutions with the user first.

## Extend the configuration

New providers and skills can use `configured` without recommendations. Tiers may share a model. Matching tier names across providers imply no equivalence in quality or cost.

Before saving a recommendation, compare teams on identical representative cases with independent grading. Include failures, retries and corrections in the cost per accepted result. Record the provider and tested scope.
