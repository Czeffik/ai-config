# Codex agents, profiles and skill discovery

The optional `codex` package supplies six [roles](#delegate-a-role) and three [CLI profiles](#choose-a-profile). The [agent-temp plugin](#disposable-agent-files) has a separate installation. Keep this checkout available for role instructions and linked profiles. The [shared installation](installation.md) and its `all` selector manage the collaboration contract, rules, model settings and skills separately.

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
| [Role definitions](../clients/codex/agents/) | Regular file `agents/<name>.toml` and receipt `agents/<name>.toml.ai-config` |
| [CLI profiles](../clients/codex/profiles/) | Symlink `<name>.config.toml` |

Codex CLI 0.177.4 can list a role and then [reject its symlinked file when starting it](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/src/agent/role_tests.rs#L102-L122). To migrate from an earlier installation, review `bash update.sh codex` and then run `bash update.sh codex --apply`. Both install and update convert links pointing exactly to this checkout. Only update refreshes existing copies after source edits.

The receipt records the absolute source TOML path on line one and the SHA-256 digest of the installed bytes on line two. Agents use that path to find related instructions even when installed separately. Update and removal check both files. They preserve edited copies, incomplete pairs, personal files and foreign links. An occupied destination without valid ownership blocks installation and update before any writes. Back up local edits and reconcile them with the source before moving a conflicting pair aside and reinstalling.

Update removes unchanged copies and their receipts when the source disappears. Removal also cleans up owned legacy links. A failed operation attempts to restore the originals. If rollback cannot restore an agent, inspect the reported backup location before retrying. The scripts refuse a symlinked `agents` directory and leave `config.toml`, credentials and Claude settings alone.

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

After installing both `all` and `codex`, start in the target project. This macOS example reads the shared OpenAI coordinator from [models.json](../config/models.json). It assumes the shipped `configured` selection, the shared coordinator assignment and a string model ID. Substitute your approved plan path and task in the prompt.

```bash
settings="$HOME/.ai/config/models.json"
tier=$(plutil -extract defaults.coordinator raw -expect string "$settings") &&
model=$(plutil -extract "providers.openai.$tier" raw -expect string "$settings") &&
codex --profile development --model "$model" '$implement-change Implement the retry card in documentation/checkout/plan.md.'
```

Invoke `$implement-change` with the agreed task in an existing or fresh execution session. Changing the JSON alone cannot switch a running model. To keep the current coordinator, request it explicitly or set the role to `session` and omit the model lookup and `--model`. For other selection modes or object assignments with effort, follow the [selection guide](../config/agent-tiers.md).

If you want the CLI to manage delivery, [project tasks](project-tasks.md) include plan review and run approved checks on the host. [Registered delivery](ai-runner.md#choose-a-delivery-mode) requires an external plan review receipt before approval and a separate runtime for execution.

## Delegate a role

Ask the coordinator for a role by name. For example, `Delegate the approved retry card to implementer. Use the ai-config model settings and report the model and effort used.` To run the full [implementation workflow](#implement-a-planned-change), invoke `$implement-change`.

The current conversation keeps its model. The coordinator reads the [shared settings](../config/agent-tiers.md) and passes the selected model and mapped `reasoning_effort` explicitly to the new agent. The shipped role files leave these fields unset, so omitting the launch settings can cause Codex to use its own defaults or inherit the parent's model. From the checkout root, preview standalone assignments with `./bin/ai-runner models implement-change --provider openai` after [building the optional local application](ai-runner.md#build-and-preview-models). The shared settings also support manual resolution for standalone skills. Nested delivery work uses the delivery team's assignments.

[Custom agents](https://learn.chatgpt.com/docs/agent-configuration/subagents) inherit the parent session's permissions. Instructions to avoid edits do not create an isolated sandbox. Supply the relevant brief and evidence in a fresh context. Verify the model and effort where observable. If a selection is unavailable, report the gap and agree on a substitution first. The evaluation runner uses the default worker setting. Its participant model is a separate benchmark input.

- `planner` optionally drafts [one service refinement](../skills/define-task/references/plan-one-service.md). The coordinator resolves decisions and updates the shared plan. Request it with `$define-task Delegate refinement of the booking service to a planner and integrate its draft into the approved initiative.`
- `implementer` reads [one assignment](../skills/implement-change/references/implement-one-assignment.md) directly, edits only its scope, adds tests and returns the diff and results. The coordinator owns integration and commits.
- `reviewer` checks an artifact against [review criteria](../rules/review.md) and returns findings to its author.
- `researcher` investigates a bounded question and returns cited findings for [research-topic](../skills/research-topic/SKILL.md).
- `eval-runner` inspects [evaluations](evaluations.md) offline in the requested ai-config checkout. Only an explicit user request for a live measurement authorizes paid participant sessions. Publishing a report needs write access to the checkout.
- `cleanup` follows the [agent-temp procedure](../clients/codex/agent-temp/skills/agent-temp/SKILL.md) to inspect an assigned directory or clean up after its own disposable command. The original owner handles its existing scratch. See [delegation and ownership](#delegate-a-disposable-operation).

For an offline discovery check on Codex CLI 0.177.4, run `codex --profile development debug prompt-input | grep -oE '(cleanup|eval-runner|implementer|planner|researcher|reviewer):'`. Expect all six role names with a model that supports delegation. This checks discovery only. A fresh offline home may lack the selected model's capabilities until the client has a current model catalog.

To check actual delegation in a new session, ask `Use eval-runner to report the attempt count from uv run tests/evals_runner/evaluate.py matrix --plan. Do not start a live measurement.` Verify that a separate agent starts and returns the count. Delegation uses model capacity even though the preview starts no evaluation participants.

## Skill policies

The [explicit-invocation skills](contributing.md#skills) set `policy.allow_implicit_invocation` to `false` in Codex. The same directories use [`disable-model-invocation`](https://code.claude.com/docs/en/skills#control-who-invokes-a-skill) in Claude Code. Invoke them directly when you need their result. The decision evaluator supplies the Codex invocation only in the skill condition.

The normal skill installation carries each skill's `agents/openai.yaml`. [define-task](../skills/define-task/agents/openai.yaml), [implement-change](../skills/implement-change/agents/openai.yaml) and [research-topic](../skills/research-topic/agents/openai.yaml) set `policy.allow_implicit_invocation` to `true` so Codex can match a natural-language request. Explicit invocation with `$` and the skill name remains available. For a procedure intended only for explicit invocation, set this [Codex policy](https://learn.chatgpt.com/docs/build-skills#optional-metadata) to `false`.

## Disposable agent files

Repeated builds and test runs can leave a dependency tree in every temporary copy. The optional [agent-temp plugin](../clients/codex/agent-temp/plugin.json) gives a local Codex agent a private directory for each operation. Its [skill](../clients/codex/agent-temp/skills/agent-temp/SKILL.md) directs commands to that directory. The [stop hooks](../clients/codex/agent-temp/hooks/hooks.json) reclaim only directories explicitly released by the corresponding agent. Both `all` and `codex` leave the plugin uninstalled.

### Delegate a disposable operation

The optional `codex` package installs the [cleanup role](../clients/codex/agents/cleanup.toml). Its installation receipt points back to the checkout, so the role works without the marketplace plugin. The plugin alone supplies the skill and hooks. Neither installation turns on automatic cleanup by itself.

For example, ask the coordinator to delegate a read-only inspection of a test directory to `cleanup`. For a build, delegate the disposable operation itself so the same child can clean its outputs. To reclaim a directory created earlier, use the [direct command](#check-disk-space-without-installing-the-plugin) in the original agent.

Resolve `skills.agent-temp.roles.cleanup` using the [shared selection guide](../config/agent-tiers.md). The shipped assignment selects the lightweight tier with low effort. From the checkout root with the [local runner built](ai-runner.md#build-and-preview-models), preview the assignment with `bin/ai-runner models agent-temp --provider openai`. Pass the resolved model and effort when launching the child.

Before the child writes, confirm the runtime identity for that launch differs from the parent's. If needed, have the child report its original thread ID and check it against the launch in the same conversation. Without that confirmation the role can only inspect. Never override an ID or send a synthetic stop event to clean a different session. The role leaves old worktrees, shared caches and files outside the helper to a separate, authorized maintenance task.

### Check disk space without installing the plugin

From the checkout root, use the same Python 3.12 helper as the hooks. Run the preview in the original Codex agent's environment.

```text
python3.12 -I clients/codex/agent-temp/skills/agent-temp/scripts/scratch.py cleanup
```

Append `--apply` to sweep all directories already released by this agent at execution time. For a cleanup request, this one command includes the report. It takes no target path. No plugin installation, model call or package download is required.

- `active` and `ready` count this agent's receipts before the operation. Only ready receipts are considered. A new agent can see zero even when other agents have large working directories.
- `cleared` counts completed receipt removals, including any left after an earlier directory removal. A nonzero `failed` count means some operations did not finish cleanly and the command exits with status 1. Check what remains before retrying. Some or all files may already be gone if the helper could not confirm completion. Missing or invalid identity prevents cleanup.
- `free_before_bytes` and `free_after_bytes` measure the filesystem containing system temp. Divide by 1,073,741,824 for GiB. A missing reading is `null`. Other processes can change the difference.

For a read-only survey, pass a physical directory path. From the checkout root, this command inspects the checkout.

```text
python3.12 -I clients/codex/agent-temp/skills/agent-temp/scripts/scratch.py inspect .
```

The scan starts inside the directory you supply. Below that root it counts `node_modules`, `_cacache`, `.next` directories and `.git` markers without entering them. It skips symlinks and nested mounts and shows up to three relative examples per kind. Check `truncated` and `errors` before interpreting a zero. The scan examines up to 200,000 entries within five levels of the chosen directory. A scan with errors exits with status 1. Truncation alone leaves status 0. Repeat on a narrower directory if needed. Copies can share disk blocks on APFS. The report makes no space estimate and cannot authorize deletion. To prevent repeated test copies, direct new builds to [disposable scratch](#lifetime-and-recovery).

### Try it in isolation

Use local Codex CLI with plugin and hook support, Python 3.12 on the command and hook PATH, and a writable system temporary directory. The checks below use disposable homes. Run from the checkout root.

```bash
python3.12 -B -m unittest discover -s tests -p test_agent_temp.py
python3.12 -B -m unittest discover -s tests -p test_codex_discovery.py
```

The first suite exercises disposable directories and simulated events. The second checks [shared package discovery](contributing.md#check-a-change) and, in a separate fresh home, uses the installed Codex CLI to discover the plugin skill and both hooks without trusting them or starting a model session. The helper suite ran on macOS and in a Linux Python 3.12 container with a temporary filesystem. Linux requires readable mount IDs under `/proc/self/fdinfo` and user extended attributes on `/tmp`. Plugin discovery was checked on macOS with Codex CLI 0.177.4.

To opt in for a separate local Codex home, start in this checkout and set `CODEX_HOME` to a new dedicated directory before using the [local marketplace](../clients/codex/.agents/plugins/marketplace.json). Keep that same variable set for the client that uses the plugin.

```bash
export CODEX_HOME="$(mktemp -d)"
codex plugin marketplace add ./clients/codex
codex plugin add agent-temp@ai-config-local
codex plugin list --marketplace ai-config-local --json
```

Expect one installed plugin. Review the installed code and the two [Codex hooks](https://learn.chatgpt.com/docs/hooks#plugin-bundled-hooks) in `/hooks` before trusting them. In a new local session, ask `$agent-temp:agent-temp Check the archived README in disposable space.` To disable the plugin, remove it in that same isolated home with `codex plugin remove agent-temp@ai-config-local`. Removing the plugin leaves any outstanding directories in place.

### Lifetime and recovery

- For one synchronous command, `run` sets temporary directory variables and cleans after a normal exit, including a nonzero exit, once the process group is gone. It preserves the command status. Tools with explicit output paths must write inside that directory. Keep evidence, persistent worktrees and shared caches elsewhere. A detached process can escape the group check, so use `create` instead when a process may outlive the command.
- For several commands, keep the path printed by `create`. Call `release` with its final component only after all users finish. A stop can be followed by more work. Only a released directory is eligible. `Stop` selects the session ID and `SubagentStop` selects the child ID. Missing or unsupported identities cause no cleanup. A hook returns an empty response and never requests another turn.
- The helper keeps a lock during a foreground command to prevent early release. It records directory identity outside the workspace under `/tmp/codex-agent-temp-<uid>/<thread-id>/` (on macOS, `/private/tmp`). It uses the original `CODEX_THREAD_ID` and checks ownership and directory identity. Each agent must put only its own disposable files there. Processes sharing the same OS account can change each other's files. This is a cooperative convention.
- If interrupted, inspect the reported path and confirm its consumers have stopped before releasing it from the original agent. Use `sweep` there to retry released directories after a skipped or interrupted hook. A nonzero sweep status calls for inspection. Replaced directories, unexpected ownership, hard links and mount boundaries can leave partial cleanup. Do not retry with a different agent's ID. Existing temporary files outside the helper stay untouched.
