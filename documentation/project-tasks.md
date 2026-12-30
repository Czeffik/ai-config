# Work on a trusted Git project

Use `ai-runner task` to turn a request into an independently reviewed plan, then into verified commits on a local branch. You can stop after planning. No coordinator session stays open between steps. This mode serves a local operator or a program acting with the operator's authority. It never pushes, integrates into the original branch or issues [registered delivery receipts](runner-design.md#profile-and-cli).

## Preview guidance offline

Use the preview to see which instructions a proposed step would receive before spending credits or granting access to a project. From an ai-config Git checkout with the [launcher built](ai-runner.md#build-and-preview-models), run the [Orders example](../ai-runner/examples/orders.json).

```sh
bin/ai-runner --json task preview ai-runner/examples/orders.json
```

This example keeps prior assertions and independently checks a stored number and a missing number. Its proposed correction addresses a failure in the missing case. The six projections cover root planning, plan review, implementation, correction, code review and runner-owned commit preparation. The proposed paths can be new. No Orders implementation is required. The preview needs no login, starts no session, runs no project command and creates no task, worktree or commit.

Each phase lists its responsibility, selected sections, skipped sections and reasons. Look up a selected key in `sources` to see the exact text, Git revision, file SHA-256 and excerpt SHA-256. An `inline` excerpt belongs in the short instruction. A `reference` is available in that same catalog for the applicable detail. The phase digest covers its instruction and ordered source keys, delivery modes and excerpt digests. Keep the output private because it contains project guidance. Selection proves neither reading nor compliance. Observed use, settings and commit evidence stay unknown.

To try another one-step proposal, supply a regular JSON file up to 64 KiB in the same format. Run the built launcher by absolute path at the target Git root. Use the illustrated [one-step plan](../ai-runner/examples/orders.json) with explicit criteria and no open questions. Preview takes top-level `subjects` and omits the live plan’s `steps[].scope`. The title is the proposed commit message. Supply hypothetical failure feedback in `correction`. In `subjects`, declare the affected boundaries instead of relying on file extensions.

- Use `code`, `domain`, `entry-point` or `adapter` for implementation. The last two select their respective integration checks. Select `complete-flow` and `deployed` separately when needed.
- Use `design`, `system` or `cloud` for technical decisions, service guarantees or cloud choices. Use `documents`, `diagrams` or `decision-record` for maintained material.
- Optionally supply profile names by role, for example `"profiles": {"implementer": "development"}`. Names are requests only. No profile is loaded. The usual [recipe](#configure-another-project) or `--config FILE` can override model and effort. The launcher uses the committed [delivery team](../config/models.json) and reports the requested settings separately. Runner ownership, isolation, operator approval and trust stay fixed.

The [selector](../ai-runner/src/domain/project-guidance-map.ts) uses the launcher HEAD for rules and skills, and the target HEAD for root and ancestor `AGENTS.md` files. Staged and working changes cannot replace those sources. The preview follows direct read, follow, apply, use and check instructions with relative Markdown links. It recognizes list items such as `- Code → [checks](checks.md#orders)`, the collaboration and testing map conditions, subject names and phase names. Plain references and fenced examples do not require a read. A required link to a skill reuses the role mapping when the pinned procedure matches. A different or unmapped procedure blocks the preview to avoid assigning coordinator duties to another role. Use explicit map conditions for conditional obligations. Arbitrary natural-language conditions are outside this preview.

A missing required file or section, unknown map condition, ambiguous excerpt or exceeded [guidance limit](../ai-runner/AGENTS.md#scope-for-a-runner-assignment) stops the preview with a nonzero exit. Both inline and referenced text count toward the phase limit. Fix the source or narrow the proposed scope and repeat the preview.

## Start in ai-config

Use macOS or a compatible Unix host with Git, the [pinned Node version](ai-runner.md#build-and-preview-models) and the standalone Codex CLI at `~/.local/bin/codex`. Check the existing ChatGPT login. The launcher passes no API key and does not select paid API authentication. **Each `--live` invocation permits real ChatGPT usage.** Credits may apply. A cap on role starts cannot guarantee a currency ceiling.

[Build the launcher](ai-runner.md#build-and-preview-models) and keep it on this revision. From the ai-config root, put the launcher on PATH and check this checkout's setup. For another project, change to its Git root after exporting PATH.

```sh
export PATH="$PWD/bin:$PATH"
ai-runner task doctor
```

Doctor reports login, HEAD, configuration and requested roles without running project commands or starting sessions. Check that `planning` and `checksConfigured` are both `true` before an interactive run. A missing login gives a nonzero exit. Doctor does not certify the build.

Only in a trusted project, replace the example request with your own. Use a terminal for interactive planning and approval. For planning alone or a noninteractive shell, use [`task plan`](#script-individual-decisions).

```sh
ai-runner task run 'Add a concise task list summary with a regression test.' --live --trust-project
```

The interactive command pauses for necessary clarifications. With checks configured, it prompts for approval after a passing review. Review the editable files, exact commands, models and limits. The prompt shows the full 64-character plan reference and labels its first 12 lowercase hexadecimal characters as the approval code. Type the code exactly as shown to approve. An empty line or any other input saves the reviewed plan and exits without approval or execution. The runner records approval against the full reference before execution. After execution, inspect the verified branch. Acceptance is a separate decision.

**Use only trusted repositories, commands and candidates.** The model can inspect project files. Share only material suitable for your account. The runner requests read-only shell access, disables nested agents and uses fresh sessions. Inspect applicable local execution policies. Run only on a host where those policies preserve isolation. Setup and verification run directly on the host as your user, with access to your home and network. A modified test or build script can execute code. A Git worktree separates source edits but cannot contain hostile code. Use a disposable host for uncertain inputs. Keep the private task directory and worktree under exclusive control.

## Configure another project

Keep the built launcher on PATH. From the top level of a primary or linked Git checkout, `ai-runner task init` creates `.ai-runner.json` with empty `setup` and `checks` arrays without overwriting an existing file. Edit it locally or supply `--config /absolute/path/to/recipe.json` to doctor, plan, run or revise. **Repeat `--config` on each scripted revision** to keep using that file. Without it, `revise` reloads the project default. The [ai-config recipe](../.ai-runner.json) installs locked dependencies, builds and runs package checks. An illustrative Python recipe follows.

```json
{
  "setup": [],
  "checks": [["python3", "-m", "pytest", "-q"]],
  "maxCalls": 12,
  "parallel": 2,
  "planRevisions": 1,
  "corrections": 2,
  "timeoutSeconds": 360
}
```

Each inner array is one executable and its literal arguments, with the worktree root as the working directory. Supply the executable on PATH or by path, for example `["./gradlew", "test"]`. No shell expansion occurs. Setup runs once before the first edit. Checks run in order after every applied batch, including corrections. A nonzero setup exit stops for inspection. A failing check supplies feedback. Keep generated files ignored, commands finite and output free of secrets. Checks receive a limited environment including PATH, HOME and a temporary directory. They do not inherit API keys or Git overrides.

When you already know affected paths, you can supply an optional `scope` array in the recipe. For example, use `"scope": [{"files":["api/lookup"],"subjects":["entry-point"]},{"files":["guide/lookup"],"subjects":["documents"]}]`. These are planning hints. They grant no editing permission. Use up to 24 exact paths, each in one group, and one or more distinct [subjects](#preview-guidance-offline) per group.

The planner partitions each step’s files into subject groups based on the behavior, boundaries and checks involved. Every file must appear exactly once in that step’s scope. The independent reviewer must block incomplete or inapplicable declarations, such as a missing `adapter` subject for an external client. Check the assignments with the displayed plan before approval. A revision changes the plan reference.

A missing recipe or an empty `checks` array still permits planning. Add at least one check and revise the plan before approval. The [recipe](../ai-runner/src/domain/project-task.ts) must be a regular JSON file up to 64 KiB with at most eight setup commands and 16 checks.

| Optional setting | Default | Range |
| --- | --- | --- |
| `maxCalls` across revisions and execution | 16 | 1–48 |
| `maxTokens` measured input plus output | Unset | Positive safe integer |
| `parallel` simultaneous detail planners or authors | 2 | 1–4 |
| `planRevisions` additional automatic drafts per revision | 1 | 0–3 |
| `corrections` per step | 2 | 0–4 |
| `timeoutSeconds` for each session or command | 360 | 1–1800 |

The token threshold is checked before each batch of model calls. Cached input counts once as part of input, and reasoning counts once as part of output. A batch that starts below the threshold may finish above it. Missing measurements block new launches when a token threshold is configured. A failed preparation also consumes a call slot conservatively.

Roles use the launcher's [deliver-task assignments](../config/agent-tiers.md). To override a role, add a `models` object such as `{"planner":{"model":"gpt-6.2-sol","effort":"medium"}}`. Roles are `planner`, `planReviewer`, `implementer`, `corrector` and `codeReviewer`. Each override requires a model and low, medium or high effort. Failed launches do not switch models. Only the displayed, frozen settings apply until revision.

## Script individual decisions

From the project root, replace the request below. Use `--json` before `task` for structured stdout. Progress and diagnostics go to stderr. Replace ID with the returned `id`. Inspect the phase, plan and `next` command after each operation.

```sh
ai-runner --json task plan 'Describe your change' --live
ai-runner task list
ai-runner task status ID
```

To answer a question or change the plan, supply the full current `ref` in place of REF. A revision invalidates approval. Read the new plan and use its new reference for the next decision.

```sh
ai-runner task revise ID 'Clarification or requested change' --ref REF --live
```

For a reviewed plan, approve only the version you inspected. Use all 64 characters of REF. Approval requires enough call slots for at least one implementation and one review per step. Execution is a separate operation that runs the approved commands and candidate code on this host.

```sh
ai-runner task approve ID --ref REF
ai-runner task execute ID --live --trust-project
ai-runner --json task report ID
```

At `ready`, inspect the commits on `ai-runner/task-ID`, the reported worktree, check results and remaining risks. To accept, replace HEAD with the final `head` from the report. Acceptance records a local decision and leaves the branch in place.

```sh
ai-runner task accept ID --ref HEAD
```

Planning reads the current committed Git snapshot. Uncommitted files and ignored build products are excluded. The recipe is an explicit input and may be uncommitted. The planner can ask questions or return up to eight ordered steps with exact files and dependencies. For multiple steps, fresh planners detail the approaches and tests in parallel. An independent session reviews the combined plan. Blocking findings require a corrected plan and fresh review. If the source HEAD moves between planning and execution, start a new plan.

Approval binds the repository, base commit, requirements, revision, plan, recipe and requested team. Use `--delegated` on approve when explicitly authorized to decide for the operator. Local decisions record intent under the account, without proving who operated the keyboard. Never claim a human decision for an automated run.

Independent steps with disjoint paths can produce proposals concurrently against the same read-only revision. Setup and checks must leave the tracked tree unchanged. The runner applies proposals in order in the private worktree, checks the staged tree, obtains independent review and records one direct-child commit per passing step. The final review includes the cumulative changes and original requirements. A failed check or blocking review returns evidence to the corrector. Every changed version must pass checks and review again. Local Git identity is used when configured in the repository, otherwise commits identify AI Runner.

## Inspection and recovery

The default store is `~/.ai-runner-projects/project-tasks/ID`. For a separate local store, pass the same `--home /absolute/private/path` before `task` each time. The directory must be outside Git checkouts, owned by your account and inaccessible to others. Keep the launcher revision, source checkout, private SQLite files and linked worktree available. No history or worktree is deleted automatically.

Status and report work during another writer's session. Report includes the ordered history, reviews, bounded command output, call timestamps, requested model and effort, token observations and timing. Elapsed time spans creation through the last recorded event, including decision waits. Input includes cached tokens. Output includes reasoning. Missing counters or exact-day prices remain unknown. API equivalents use the launcher's bundled rates and requested model. They cannot establish actual charges or the effective model. Treat reports, local state and check output as sensitive.

A nonzero exit indicates rejection or stopped work. The next command for a normal decision appears in status. After a confirmed stopped attempt, inspect the report and use `ai-runner task resume ID --live` for planning or add `--trust-project` for execution. A fresh call consumes the remaining allowance. Repeating resume cannot raise limits. Failed setup may have partial effects. Inspect it before explicitly retrying. A saved pending effect with no live writer requires manual inspection. Never remove the reservation to force a retry. Preserve the files, compare refs, staged changes and command effects, and start a fresh task from a known safe commit when necessary.

## Scope and limits

Use regular files in local SHA-1 repositories. The [Git adapter](../ai-runner/src/infrastructure/config/project-git.ts) refuses configured Git filters when creating or verifying a task worktree. Planning uses bounded Git object reads (64 MiB batch output), omits symlinks and submodules from role views and provides [scoped guidance](../ai-runner/AGENTS.md#scope-for-a-runner-assignment) from the pinned revision. Each role gets its own view of the committed or staged tree without build products, the Git directory or links. A linked AGENTS.md or a write request through an omitted link stops dispatch. Additional linked guides are read from the snapshot on demand. Direct read, follow and apply instructions with relative Markdown links in scoped AGENTS.md require the linked guide at the approved commit. When a candidate edits such a guide, the role receives the original instructions separately from the proposed changes.

Each step may name up to 24 exact paths containing letters, digits, dots, underscores, slashes and hyphens. Edits replace unique UTF-8 text or create a file. Insertions into existing empty files, renames, deletes, binary edits and changes to the task recipe are outside this workflow. The step diff must fit 128 KiB. Checks retain up to 64 KiB of output and stop on excessive process output. For changes to ai-config itself, run the [complete package checks](ai-runner.md#verify-the-package) separately before handoff.
