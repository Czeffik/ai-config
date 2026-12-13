# Agent tiers

Follow symlinks to read [models.json](models.json) beside this file. Honor explicit user choices for the roles and effort settings they cover.

## Select a model

Follow `defaults.selection` for skill teams.

- `configured` — Resolve each entry in `skills.<skill>.roles` as a tier or a key in `defaults`. Apply any `provider_overrides.<provider>.roles.<skill>` and `provider_overrides.<provider>.defaults` to the corresponding maps before lookup. Only listed entries change.
- `recommended` — Use the skill's saved recommendation when provider and scope match. Otherwise explain the gap and offer the configured team.
- `ask` — Present the configured team and any matching recommendation. Ask once for the whole run.

Without a skill assignment, use the provider's effective `defaults.coordinator` for coordination and `defaults.worker` for other agents, including `eval-runner` and individual decision tasks. For [independent reviews](../rules/review.md#reviewer-tiers), use `defaults.reviewer` unless overridden. Requested specialists use `review_specialists.<role>` or, if absent, `defaults.reviewer`.

In `research-topic`, use `researcher` for any research assignment. In older role maps and recommendations, read `language_researcher` only when `researcher` is absent from that map.

## Launch agents

- `session` keeps the current coordinator. `inherit` uses the coordinator's effective model.
- Look up tiers in `providers.<provider>`. A model ID leaves effort to the client. An object sets both `model` and `effort`.
- Pass the selected model and any configured effort explicitly when supported. In Codex, use `reasoning_effort` for delegated agents. Verify both settings where observable. Switch coordinators through a supported session or launch mechanism. Report unavailable choices and agree on substitutions with the user first.

## Extend the configuration

New providers and skills can use `configured` without recommendations. Tiers may share a model. Matching tier names across providers imply no equivalence in quality or cost.

Before saving a recommendation, compare teams on identical representative cases with independent grading. Include failures, retries and corrections in the cost per accepted result. Record the provider and tested scope.
