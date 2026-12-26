# Configure models and effort

Edit [models.json](models.json) to set the team used by shared skills. `defaults` holds the coordinator, worker and reviewer assignments. `skills.<skill>.roles` sets assignments for a particular skill. The roles in `skills.deliver-task.roles` form the delivery team, including its nested planning, implementation and review work.

A string assignment names a tier, a default group such as `worker`, or a runtime choice such as `session` or `inherit`. An assignment object can set `tier`, `effort` or both. Use `low`, `medium` or `high` for a portable effort request. `effort: "default"` lets the client choose by omitting the effort argument.

The same [selection rules](agent-tiers.md) apply to runtime assignments and the offline preview. Set one field to keep the other field's configuration fallback. OpenAI with Codex and Anthropic with Claude Code are the shipped provider and client pairs.

## Preview a role change for one provider

Add the `openai` entry below inside `provider_overrides`, keeping the existing `anthropic` entry. The delivery planner still uses the shared `worker` assignment, which currently selects Sol, with low effort from this override.

```json
{
  "openai": {
    "roles": {
      "deliver-task": { "planner": { "effort": "low" } }
    }
  }
}
```

Replace the `deliver-task` entry under `provider_overrides.anthropic.roles` to keep the Haiku implementer and set its effort to medium.

```json
{
  "deliver-task": { "implementer": { "tier": "lightweight", "effort": "medium" } }
}
```

To configure both providers, use the same assignment syntax in `defaults` or `skills.<skill>.roles`. Update `providers.<provider>.<tier>` to change the model ID for a tier. Existing string model IDs and objects with `model` and `effort` remain valid.

A programmatic conflict assignment uses the [delivery implementer settings](agent-tiers.md#select-a-model). Preview `deliver-task` to see the defaults used when preparing that profile. `skills.resolve-conflict.roles.implementer` supplies the standalone assignment.

## Check your changes offline

From the ai-config root with the [local runner built](../documentation/ai-runner.md#build-and-preview-models), run both previews. They use the checkout's settings without starting a model client or Docker. It shows each role's model and effort with their configuration sources. Client defaults, session models and inherited settings may depend on the actual run.

```bash
./bin/ai-runner models deliver-task --provider openai
./bin/ai-runner models deliver-task --provider anthropic
```

Associate [models.schema.json](models.schema.json) with `config/models.json` in an editor that supports JSON Schema Draft 2020-12 for completion and structural checks. Use the preview to check tier references and client effort combinations for the roles you changed.
