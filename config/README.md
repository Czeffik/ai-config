# Configure models and effort

Edit [models.json](models.json) to set the team used by shared skills. `defaults` holds the coordinator, worker and reviewer assignments. `skills.<skill>.roles` sets assignments for a particular skill. The roles in `skills.deliver-task.roles` form the delivery team, including its nested planning, implementation and review work.

A string assignment names a tier, a default group such as `worker`, or a runtime choice such as `session` or `inherit`. Keep string assignments in settings used by live workflows. For offline previews, an object can set `tier`, `effort` or both. Use `low`, `medium` or `high` for a portable effort request. `effort: "default"` lets the client choose by omitting the effort argument.

In configured mode, the preview checks each field in the request, provider role override and shared skill role in that order. For effort, it then checks the effective defaults referenced by tier aliases, followed by the defaults for the role's group. Provider defaults take priority over shared defaults for the fields they supply. After choosing a tier, the preview looks up its model in `providers.<provider>` and uses its legacy effort, if any, as a fallback. The `efforts.<provider>.<client>` map translates a portable request to the client's setting. The shipped pairs are OpenAI with Codex and Anthropic with Claude Code. See the [selection guide](agent-tiers.md) for aliases, runtime choices, reviewers and scoped recommendations.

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

To preview changes across providers, use the same assignment syntax in `defaults` or `skills.<skill>.roles`. Update `providers.<provider>.<tier>` to change the model ID for a tier. Existing string model IDs and objects with `model` and `effort` remain valid.

## Check your changes offline

From the ai-config root, run these commands with Python 3.9 or later. This preview uses the checkout's settings and needs no model client or Docker. It shows each role's model and effort with their configuration sources. Client defaults, session models and inherited settings may depend on the actual run.

```bash
python3 -m json.tool config/models.json > /dev/null
./ai-runner models deliver-task --provider openai
./ai-runner models deliver-task --provider anthropic
```

Associate [models.schema.json](models.schema.json) with `config/models.json` in an editor that supports JSON Schema Draft 2020-12 for completion and structural checks. Use the preview to check tier references and client effort combinations for the roles you changed.
