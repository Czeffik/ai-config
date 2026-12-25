# Agent tiers

Follow symlinks to read [models.json](models.json) beside this file. Honor explicit user choices for the roles and effort settings they cover.

## Select a model

Follow `defaults.selection` for skill teams.

- `configured` uses the skill's role map and effective defaults.
- `recommended` uses the saved recommendation when the provider and scope match. A saved role entry takes the place of that role's configured entry and uses effective defaults for missing fields. Otherwise explain the gap and offer the configured team.
- `ask` presents the configured team and any matching recommendation. Ask once for the whole run.

For planning and review in `deliver-task`, and implementation and review resumed from a delivery run, use the resolved delivery team's assignments for both tier and effort. A fresh execution session keeps its selected session model; do not relaunch the planning coordinator. `skills.deliver-task.roles` and its provider overrides govern those roles throughout the run. Use the other skills' role maps for their standalone runs.

For `resolve-conflict` in a delivery run, select `implementer` from the delivery team when preparing the profile. The runner uses that frozen assignment for the conflict attempt. An explicitly approved specialist selection is bound in the profile before execution. Use `skills.resolve-conflict.roles.implementer` for standalone delegation.

## Resolve tier and effort

An assignment string sets the tier. An assignment object can set `tier`, `effort` or both. In configured mode, check the following sources independently for each field.

1. Explicit request for the role. An explicit model ID can take the place of a tier.
2. Role entry in `provider_overrides.<provider>.roles.<skill>`.
3. Role entry in `skills.<skill>.roles`.
4. Effective defaults. Use the provider's default fields first and fall back to `defaults` for missing fields. A tier alias such as `worker` refers to its default group. For effort, check aliases before the defaults for the role's group. A group name with no effective tier can refer to a provider tier of the same name. Within defaults, a matching provider tier takes precedence over a group alias.

Look up the selected tier in `providers.<provider>`. A tier can hold a model ID or an object with `model` and a legacy `effort`. Use legacy effort only after the sources above when resolving a team. For direct tier selection, such as a benchmark, use the requested effort, the tier's legacy effort or the client default in that order.

Without a skill assignment, use the provider's effective `defaults.coordinator` for coordination and `defaults.worker` for other agents, including `eval-runner` and individual decision tasks. For [independent reviews](../rules/review.md#reviewer-tiers), use `defaults.reviewer` unless overridden. Requested specialists use `review_specialists.<role>` or, if absent, `defaults.reviewer`.

In `research-topic`, use `researcher` for any research assignment. In older role maps and recommendations, read `language_researcher` only when `researcher` is absent from that map.

## Launch agents

- `session` keeps the current session model. `inherit` uses the coordinator's effective model. Resolve effort independently for each role.
- Map `low`, `medium` and `high` through `efforts.<provider>.<client>`. If a legacy configuration omits the entire `efforts` map, pass through those portable values. Omit the effort argument for `default` or when no effort is configured. Reject unknown tiers and unknown or unsupported effort before dispatch.
- Pass the selected model and mapped effort explicitly when supported. In Codex, use `reasoning_effort` for delegated agents. Verify both settings where observable. Switch coordinators through a supported session or launch mechanism. Report unavailable choices and agree on substitutions with the user first.
- Resolve any session model, recommendation scope or user choice when preparing an actual run.

## Extend the configuration

New providers and skills can use `configured` without recommendations. Tiers may share a model. Matching tier names across providers imply no equivalence in quality or cost.

Before saving a recommendation, compare teams on identical representative cases with independent grading. Include failures, retries and corrections in the cost per accepted result. Record the provider and tested scope.
