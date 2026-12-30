# Install, update and remove ai-config

Clone or copy the complete checkout to a stable location on your Mac. Run the lifecycle commands from its root using the built-in Bash and macOS utilities. The scripts need no package manager or additional runtime. The optional [local runner](ai-runner.md#build-and-preview-models) has its own build and prerequisites.

## Preview and apply

All operations preview by default. Inspect the paths and any conflicts, then rerun the chosen command with `--apply`.

| Operation | Preview | Effect when applied |
| --- | --- | --- |
| Install | `/bin/bash install.sh all` | Adds missing entries and accepts existing entries owned by this checkout. |
| Update | `/bin/bash update.sh all` | Reconciles entries with the current checkout, adding available sources, removing stale entries it owns and migrating its legacy skill links. Get any desired Git updates separately. |
| Remove | `/bin/bash remove.sh all` | Removes selected entries owned by this checkout. Empty destination directories may remain. |

For example, `/bin/bash install.sh all --apply` installs the shared package. All three commands accept these selectors.

| Selector | What it manages |
| --- | --- |
| `all` (default) | Shared rules, both global collaboration entry points, model settings and implemented skills. |
| `rule NAME` | One rule. Use the filename without `.md`, for example `rule collaboration`. |
| `skill NAME` | Both clients' entries for one skill, for example `skill define-task`. |
| `codex` | Optional [Codex agents and CLI profiles](codex.md#install-or-remove-the-optional-package). |

Use `--home PATH` to choose another user directory. The Codex instruction and configuration directory defaults to `.codex` under that home. `CODEX_HOME` selects a different directory and `--codex-home PATH` takes precedence. Codex user skills still go under the selected user home's `.agents/skills`. Reuse the same home, Codex directory and checkout path for updates and removal.

## Shared destinations

| Default destination | Checkout source |
| --- | --- |
| `~/.ai/rules/NAME.md` | Individual files under [rules](../rules/). |
| `~/.codex/AGENTS.md` and `~/.claude/CLAUDE.md` | [Collaboration rules](../rules/collaboration.md), selected by `all` or `rule collaboration`. |
| `~/.agents/skills/NAME` and `~/.claude/skills/NAME` | Procedure files for each implemented [skill](contributing.md#skills). |
| `~/.ai/config/models.json` and `~/.ai/config/agent-tiers.md` | [Model settings](../config/models.json) and [selection guide](../config/agent-tiers.md), selected by `all` or `rule review`. |

Both clients receive links to `agents/openai.yaml` and immediate Markdown files under `references/` except `AGENTS.md`. Claude Code also receives a link to `SKILL.md`. The procedures and rules work without Node or the npm application. To use the optional launcher from a procedure, build it in the source checkout by following the [local runner guide](ai-runner.md#build-and-preview-models). The lifecycle scripts do not build, start or enable it. The explicit [$ai-runner skill](../skills/ai-runner/SKILL.md) resolves its [task helper](../bin/ai-runner-task) from that source checkout. Its [operations reference](../skills/ai-runner/references/operations.md) is published for both clients. The launcher, helper and compiled application stay in the source checkout.

Codex scans a regular `SKILL.md` containing the source YAML frontmatter and instructions to load the live procedure. The adjacent `SKILL.md.ai-config` records the absolute source path on line one and the SHA-256 digest of the installed file on line two. Use a checkout path without newlines. Keep rules, skills and config together so relative references and `ai-runner` resolve from the source directory. Procedure edits are live. After changing frontmatter, run an update to refresh Codex discovery.

The lifecycle scripts preserve credentials, plugins and the clients' main configuration. Install the optional [agent-temp plugin](codex.md#disposable-agent-files) separately to discover its Codex skill and stop hooks.

## Migrate existing skill links

Codex CLI 0.177.4 and desktop client 0.180.0-alpha.5.1 skip a symlinked `SKILL.md` during discovery. [Codex supports linked skill directories](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills), but those older installations expose every file added to the skill directory, including maintainer instructions.

From the original checkout, preview with `/bin/bash update.sh all`. Look for `MIGRATE` on the affected skill directories or Codex `SKILL.md` links. Review the paths and run `/bin/bash update.sh all --apply`. For one skill, replace `all` with `skill NAME`. Reuse any original home options. The separate `codex` selector manages roles and profiles only.

Only exact checkout-owned links migrate. Install can also convert individual Codex entry links. Whole-directory links require update. Removal unlinks legacy entries or removes owned procedure files and receipts, preserving existing directories and unrelated files.

### Reconcile retired delivery runtime links

From the same checkout path that installed them, preview `/bin/bash update.sh skill deliver-task`. Expect `REMOVE` for owned `run.sh`, `state.py`, `execution.py` and `loop.py` links in either client. Apply with `/bin/bash update.sh skill deliver-task --apply`, using the original home options. An exact source link can be removed even when its target is absent. Personal files and foreign links survive; removal of the skill applies the same ownership rule. Install leaves stale links for an explicit update or removal. If apply fails, the installer attempts to recreate links removed during that invocation. Preserve [legacy operational runs](runner-recovery.md#keep-legacy-runs-on-the-pinned-launcher) at their pinned original checkout and volume.

## Verify discovery

Start a fresh session in your target project. In Claude Code, inspect `/memory` or `/context` and the skill menu. In Codex, open the skill picker, for example `/skills` in the CLI. After installing `all`, expect ten [shared skills](contributing.md#skills), including explicit-only ones such as `$ai-runner` and `$deliver-task`. Check [agent roles](codex.md#delegate-a-role) separately. For a real task, check the instructions actually read, expected artifacts and applicable review and test evidence.

A remote or cloud session needs its own supported way to load the package. For another Mac, copy or clone the full checkout and preview there.

## Troubleshooting

- **Linked library directory.** The shared package uses a normal `~/.ai` directory so each rule can be managed independently. If a legacy `~/.ai` symlink blocks the operation, inspect where it points, preserve the target contents, then move the old link aside and preview again. The same check applies to `~/.ai/rules` and `~/.ai/config`.
- **Codex instructions are hidden.** A non-empty `AGENTS.override.md` in the Codex home blocks installation of the global collaboration entry point. Inspect and reconcile the existing override before retrying.
- **Codex skips installed skills.** If `~/.agents/skills/NAME/SKILL.md` is a symlink, [migrate it](#migrate-existing-skill-links). If Codex still shows an old list, restart the client. A modified entry or missing, altered or foreign receipt can block an update. Save any local edits, compare them with the source, then move the conflicting files aside and preview again.
- **Missing rule or skill.** Check the checkout and the selector name. Install reports an unknown item when the selected source is absent. If the item was previously installed from this checkout, preview `update.sh` or `remove.sh` with that selector to clean up its stale links.
- **Checkout moved or destination conflicts.** Shared link ownership follows the exact source path, even for dangling links. A checkout at a new path leaves entries owned by the old location alone. Inspect the destination and preserve personal files and foreign links. When possible, remove the old entries from the original checkout before installing from the new location. For Codex role copies, use the [receipt and recovery guidance](codex.md#install-or-remove-the-optional-package).
- **An apply fails.** The scripts check for conflicts before writing and attempt to roll back the current operation on failure. Inspect any reported cleanup failures and preview again before retrying.
