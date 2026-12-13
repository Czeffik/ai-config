# Codex agents, profiles and skill discovery

The optional Codex package supplies reusable roles for delegation and CLI profiles for common working environments. Keep this checkout available because the installed files are symlinks. The [shared installation](../README.md#install-update-or-remove-on-macos) and its `all` selector manage the collaboration contract, rules, model settings and skills separately.

## Install or remove the optional package

From the repository root, preview the desired operation with the built-in macOS Bash.

```bash
bash install.sh codex
bash update.sh codex
bash remove.sh codex
```

Add `--apply` to the chosen command after inspecting the paths. The destination defaults to `~/.codex`. Use the same `CODEX_HOME` or `--codex-home PATH` for later operations. Start a new Codex session after changes.

| Source | Destination under the Codex home |
| --- | --- |
| [Role definitions](../clients/codex/agents/) | `agents/<name>.toml` |
| [CLI profiles](../clients/codex/profiles/) | `<name>.config.toml` |

The installer leaves `config.toml`, credentials and Claude settings alone. A conflicting file or foreign link blocks installation and update before any writes. Keep personal files in place and resolve conflicts deliberately. The installer refuses to traverse a symlinked `agents` directory. Update cleans up owned links to deleted files. Removal only unlinks files belonging to this checkout.

## Choose a profile

Use Codex CLI 0.134.0 or later with [separate profile files](https://learn.chatgpt.com/docs/config-file/config-advanced#profiles). Launch from your target project. All three profiles request approvals on demand. A profile sets session defaults. Higher-priority CLI or trusted project settings and managed constraints still apply. Check effective permissions before relying on them.

| Launch | Defaults | Use |
| --- | --- | --- |
| `codex --profile development` | Workspace writes, inherited search settings | Implement and test changes |
| `codex --profile review` | Read-only sandbox, cached web search | Inspect a change |
| `codex --profile research` | Read-only sandbox, live web search | Investigate current evidence |

Choosing a profile leaves the collaboration modes `direct` and `guided` available. A profile alone does not start a skill or delegate work.

## Implement a planned change

Use `development` for both coordination and implementation. It already permits project edits and test runs. Workers inherit the session's permissions. A separate implementer profile would duplicate these settings. Git writes may still need approval.

After installing both `all` and `codex`, start in the target project. The following macOS example reads the configured OpenAI coordinator tier and its model ID from [models.json](../config/models.json). It assumes the shipped `configured` selection, a direct tier and a string model ID. Substitute your approved plan path and task in the prompt.

```bash
settings="$HOME/.ai/config/models.json"
tier=$(plutil -extract skills.implement-change.roles.coordinator raw -expect string "$settings") &&
model=$(plutil -extract "providers.openai.$tier" raw -expect string "$settings") &&
codex --profile development --model "$model" '$implement-change Implement the retry card in documentation/checkout/plan.md.'
```

In an existing session, invoke `$implement-change` with the same task. Changing the JSON alone cannot switch a running model. To keep the current coordinator, request it explicitly or set the role to `session` and omit the model lookup and `--model`. For other selection modes or model objects with reasoning effort, follow the [selection guide](../config/agent-tiers.md).

## Delegate a role

Ask the coordinator for a role by name. [Custom agents](https://learn.chatgpt.com/docs/agent-configuration/subagents) inherit the parent session's permissions. Instructions to avoid edits do not create an isolated sandbox. For independent work, supply the relevant brief and evidence in a fresh context. Before launching an implementer, researcher or reviewer, the coordinator resolves the applicable role, tier and provider using [shared assignments](../config/agent-tiers.md). Pass the selected model explicitly in the launch request and verify the observed model where available. These role files omit fixed model IDs so they can follow the shared settings. If the client cannot launch that model, report the gap and agree on a substitution first. The evaluation runner uses the default worker setting. Its participant model is a separate benchmark input.

- `planner` optionally drafts [one service refinement](../skills/define-task/references/plan-one-service.md). The coordinator resolves decisions and updates the shared plan. Request it with `$define-task Delegate refinement of the booking service to a planner and integrate its draft into the approved initiative.`
- `implementer` reads [one assignment](../skills/implement-change/references/implement-one-assignment.md) directly, edits only its scope, adds tests and returns the diff and results. The coordinator owns integration and commits.
- `reviewer` checks an artifact against [review criteria](../rules/review.md) and returns findings to its author.
- `researcher` investigates a bounded question and returns cited findings for [research-topic](../skills/research-topic/SKILL.md).
- `eval-runner` inspects [evaluations](evaluations.md) offline in the requested ai-config checkout. Only an explicit user request for a live measurement authorizes paid participant sessions. Publishing a report needs write access to the checkout.

For an offline discovery check on Codex CLI 0.177.1, run `codex --profile development debug prompt-input | grep -oE '(eval-runner|implementer|planner|researcher|reviewer):'`. Expect all five role names with a model that supports delegation. This checks discovery only. A fresh offline home may lack the selected model's capabilities until the client has a current model catalog.

## Skill policies

The [explicit skills](../README.md#explicit-requests) set `policy.allow_implicit_invocation` to `false` in Codex. The same directories use [`disable-model-invocation`](https://code.claude.com/docs/en/skills#control-who-invokes-a-skill) in Claude Code. Invoke them directly when you need their result. The decision evaluator supplies the Codex invocation only in the skill condition.

The normal skill installation carries each skill's `agents/openai.yaml`. [define-task](../skills/define-task/agents/openai.yaml), [implement-change](../skills/implement-change/agents/openai.yaml) and [research-topic](../skills/research-topic/agents/openai.yaml) set `policy.allow_implicit_invocation` to `true` so Codex can match a natural-language request. Explicit invocation with `$` and the skill name remains available. For a procedure intended only for explicit invocation, set this [Codex policy](https://learn.chatgpt.com/docs/build-skills#optional-metadata) to `false`.
