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

## Delegate a role

Ask the coordinator for a role by name. [Custom agents](https://learn.chatgpt.com/docs/agent-configuration/subagents) inherit the parent session's permissions. Instructions to avoid edits do not create an isolated sandbox. For independent work, supply the relevant brief and evidence in a fresh context. Keep model selection with the coordinator using [shared assignments](../config/agent-tiers.md). Before launching a researcher or reviewer, the coordinator resolves the applicable role, tier and provider with that guide. Pass the selected model explicitly in the launch request and verify the observed model where available. A role file alone inherits session defaults and cannot select a model from `models.json`. If the client cannot launch that model, report the gap and agree on a substitution first. The evaluation runner uses the default worker setting. Its participant model is a separate benchmark input.

- `reviewer` checks an artifact against [review criteria](../rules/review.md) and returns findings to its author.
- `researcher` investigates a bounded question and returns cited findings for [research-topic](../skills/research-topic/SKILL.md).
- `eval-runner` inspects [evaluations](evaluations.md) offline in the requested ai-config checkout. Only an explicit user request for a live measurement authorizes paid participant sessions. Publishing a report needs write access to the checkout.

For an offline discovery check on Codex CLI 0.177.1, run `codex --profile review debug prompt-input | grep -oE '(eval-runner|researcher|reviewer):'`. Expect all three role names. This checks discovery only.

## Skill policies

The normal skill installation carries each skill's `agents/openai.yaml`. Both [define-task](../skills/define-task/agents/openai.yaml) and [research-topic](../skills/research-topic/agents/openai.yaml) set `policy.allow_implicit_invocation` to `true` so Codex can match a natural-language request. Explicit `$define-task` and `$research-topic` remain available. For a procedure intended only for explicit invocation, set this [Codex policy](https://learn.chatgpt.com/docs/build-skills#optional-metadata) to `false`.
