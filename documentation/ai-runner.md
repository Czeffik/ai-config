# Use ai-runner

You can start in a chat or a terminal. Planning and implementation use separate agent sessions. The CLI creates isolated worktrees, validates Git snapshots and keeps the run history across sessions. It never pushes, merges or opens a merge request.

## First use

The launcher moved from `./ai-runner` to `./bin/ai-runner`. Update scripts and add the checkout’s `bin` directory to `PATH`. Keep the original checkout and launcher for runs started before this move.

Check the [prerequisites and storage settings](delivery.md#start-a-session). Install the shared skills deliberately and open a fresh session before invoking an agent. The CLI itself runs directly from this checkout.

**From chat**, open your target project and type `$deliver-task PROJ-123 Allow partial refunds while preserving audit history` in Codex. Use `/deliver-task` in Claude Code. The coordinator handles the CLI. You answer questions and approve a reviewed plan. The planning session returns the run ID, integration worktree and fresh-session invocation, then stops. Open the integration worktree in a fresh session and invoke `$implement-change PROJ-123` in Codex or `/implement-change PROJ-123` in Claude Code; review the finished walkthrough there.

**From the terminal**, start in the ai-config root. Run these commands in the same shell, replacing the project path, run ID and brief. Adding its `bin` directory to PATH affects only this shell.

```bash
export PATH="$PWD/bin:$PATH"
ai-runner --help
cd /path/to/your/project
ai-runner start PROJ-123 'Allow partial refunds while preserving audit history'
ai-runner list
ai-runner status PROJ-123
```

Expect `PLANNING`, the absolute integration worktree path, the recorded commit and a suggested next step. Open that worktree in your agent client and send `$deliver-task Resume PROJ-123`. For a **new** run, `ai-runner --codex start PROJ-124 'Preserve refund history'` instead launches the installed interactive Codex CLI after registration. This option uses your model account. Only the run ID enters the resume prompt. The brief is read from the run record. Default commands never launch models.

Use `ai-runner --json status PROJ-123` to see the full event history, including decisions, reviews, worktrees, commit IDs, timestamps and walkthrough. A nonzero exit means the command failed. Check stderr as well as stdout. The last saved checkpoint may differ from the live checkout.

## Preview configured models

Before a delivery, inspect the model and effort settings for every role. The preview requires Python 3.9 or later on `PATH`. From the ai-config checkout, run either command below. From another directory, use the absolute path to `bin/ai-runner`.

```bash
./bin/ai-runner models deliver-task --provider openai
./bin/ai-runner --json models deliver-task --provider anthropic
```

Choose `openai` for Codex or `anthropic` for Claude Code. The preview reads the checkout's settings offline and reports each role's tier, model, effort and configuration sources. A client default leaves effort to the client. A `session` model comes from the current session, and an `inherit` model comes from the coordinator. Where the model depends on the active session, the preview shows it as unresolved. Use the walkthrough to verify assignments observed during a run.

The preview displays the configured team in every selection mode. In `recommended` mode the preview has no task scope to match, and in `ask` mode the team choice is made during the run.

See the [model settings guide](../config/README.md) for editing examples and the [selection guide](../config/agent-tiers.md) for precedence and recommendation scope. The model preview's Python requirement is separate from the [installer prerequisites](installation.md).

## Run and assignment commands

Use the following command forms. Replace uppercase arguments, quoting multiword evidence. Run list, status, resume and compare from anywhere. Start from the intended target project. Run every other mutation from the root of the integration worktree.

```text
ai-runner list
ai-runner status ID
ai-runner resume ID
ai-runner compare ID OTHER_ID
ai-runner start ID BRIEF
ai-runner assign ID NAME [CARD]
ai-runner init ID BRIEF
ai-runner worker ID NAME PATH
ai-runner register-claim ID NAME CARD PATH
ai-runner release-claim ID NAME EVIDENCE
```

`list` shows saved runs. `status` shows a checkpoint. `resume` prints a recovery checkpoint without launching a model, including an unanswered planning question. For approved work it compares the stored claims with Git and reports the observed integration and worker states. A worker diff is not proof that its writer has stopped; confirm ownership before integrating or registering it. A matching reviewed direct-child commit is identified for recording, not recommitting. Observations are advisory and can become stale; mutation commands recheck their preconditions. Worker status is a bounded clean/changed/unknown observation, not a file listing. If the checkpoint reports truncated observations, inspect omitted claims directly before acting. `start` creates a unique integration worktree on `codex/delivery-ID`. `assign` creates a unique worker worktree on `codex/worker-ID-NAME`. IDs and names must match `[A-Za-z0-9][A-Za-z0-9_-]{0,63}`. The integration branch starts at the source HEAD, excluding local edits. Workers start at the clean, recorded integration HEAD. The default paths are `~/.codex/worktrees/delivery-ID/<repo>` and `~/.codex/worktrees/worker-ID-NAME/<repo>`. Set `AI_RUNNER_WORKTREES` to a separate absolute directory outside the project to change that parent. Keep IDs unique across the selected volume.

`assign` reserves the card before creating its worktree. A predecessor becomes complete only when its reviewed commit is recorded; its receipt retains the plan reference, commit and check and review evidence. `resume` recomputes readiness from these receipts, active claims and blocks. Use `block ID CARD EVIDENCE` and `unblock ID CARD EVIDENCE` to record and resolve a task block; its successors remain unavailable, while independent work can continue. Active claims remain in place. To correct completed work, first run `fix`, then assign its card; the correction remains pending even if its claim is released. Supply `CARD` for a multi-card plan; a single card is inferred. `status` shows pending and registered claims. Replanning requires releasing every claim: stop the worker, inspect and preserve its worktree and changes. In `CHECKED` or `REVIEWED`, run `fix` first; preserve and clear integration changes, then run `ai-runner release-claim ID NAME EVIDENCE` from the integration root. The release and supplied evidence remain in the event history; it does not delete the worktree or branch.

If a worker's changes conflict with work already recorded, stop the worker and preserve its worktree. Preserve and clear integration changes, for example with `git stash push -u`, so the index and worktree are clean; then release the old claim with evidence. Assign the card to a fresh worker name at the current HEAD. Resolve the work there, integrate it, and repeat checks and independent review.

If creation was interrupted or Git failed, inspect `ai-runner --json status ID` and `git worktree list` first. Confirm the claim's name, card, path, plan reference and starting `head`, and inspect any existing branch and worktree. If no worktree or branch exists, from the integration root create the claimed worktree at the exact recorded head with `git worktree add -b codex/worker-ID-NAME PATH HEAD`, replacing all placeholders with the inspected values. If Git left a partial worktree or branch, resolve that state only after inspecting it; do not overwrite or delete work. Once the separate linked worktree is clean and its branch and HEAD match, run `ai-runner register-claim ID NAME CARD PATH`. Registration requires the clean current integration HEAD and the same approved plan, but the worker must remain at the claim’s original recorded head even if integration has advanced. It rejects a mismatched worker head or plan and duplicate registration. If the work cannot safely be recovered, stop the worker and release the claim with evidence before replanning.

Use `init` to register an orphaned run only after inspecting its existing worktree and confirming ownership. Use `worker` to register an existing worker worktree by path only for a single-card plan without a claim. Use `register-claim` for an existing claim, including in multi-card plans. Neither recovery operation creates or overwrites worktrees. Follow the [recovery guidance](delivery.md#recovery) before using them.

For an older saved single-card run with a persisted worker but no claim, a checkpoint already in `CHECKED` or `REVIEWED` needs fresh evidence. Inspect the worker and staged work, run `ai-runner fix ID REASON`, then repeat `check` and independent `review` before committing and recording. The check recovers the claim only when the persisted assignment is unambiguous and matches the current base. If the implementation was already recorded without a card receipt, preserve that commit and run `fix ID REASON`. Assign the card, make and integrate a nonempty correction, run its checks and independent review, then commit and record it to create a receipt. Run the integrated checks, verify the new HEAD and obtain a fresh handoff and acceptance. A previously accepted run is closed; start a new run for further work.

## Compare two runs

For parallel trials, start two sessions on the same committed project revision with distinct IDs, for example `PROJ-123-A` and `PROJ-123-B`. Keep the brief, human decisions, acceptance tests and environment comparable. Give each run its own ports and test data. Point both at the same delivery volume. Keep the ai-config checkout used by each session fixed for the duration of the trial.

```bash
ai-runner compare PROJ-123-A PROJ-123-B
ai-runner --json status PROJ-123-A
ai-runner --json status PROJ-123-B
```

Compare shows whether the recorded base commits match, each final or current checkpoint, the ai-config revision at registration, and counts of questions, replans, fixes and passing reviews. Use `--json compare` for the same fields as data. A revision ending in `+unverified` indicates local changes or an incomplete check of the runner, config, rules or skills. A checkout without a readable revision reports `unknown`. Neither identifies the exact settings used. Confirm effective agents, models and effort from the walkthrough.

Inspect both diffs and reproduce the acceptance checks. For example, if one run needed two fixes and the other needed none, verify whether both correctly allow a refund equal to the balance. A shorter history can also mean missed defects. Use the [evaluation guide](delivery.md#evaluate-the-workflow) for a live rehearsal and quality criteria.

## Plan, implementation and acceptance gates

The coordinator runs modifying commands from the integration worktree root. Keep that worktree free of unstaged and untracked changes before each modifying call. Read-only commands such as `status` and `resume` do not require a clean worktree. The CLI records supplied evidence and checks Git state, but it does not verify who supplied an approval or whether the evidence is truthful. The human must actually review and approve the named plan, and a reviewer must be independent of the worker.

1. **Review and approve the plan.** Use `ai-runner ask ID QUESTION` for an unresolved decision, wait for the user and save the answer with `ai-runner decide ID ANSWER`. Prepare a UTF-8 JSON plan outside the integration worktree. It must contain `repository` (the integration worktree path), `base` (the registered commit), `goal`, `constraints` (a list), `acceptance` (a nonempty list), and a nonempty `tasks` list. Each task requires `id`, `depends_on`, `outcome`, nonempty `allowed_paths`, and nonempty `checks` with `command` and `expected` fields. Dependencies must name other tasks and form an acyclic graph. An optional `defines_contract` boolean prioritizes ready contract cards. Optional `edit_conflicts` lists task IDs that cannot be claimed concurrently; a conflict declared on either card is enough. Overlapping `allowed_paths` alone do not prevent parallel claims, so declare known incompatible edits explicitly.

   ```text
   ai-runner save-plan ID < /path/to/plan.json
   ai-runner plan ID
   ai-runner plan-review ID REF REVIEWER EVIDENCE
   ai-runner approve ID REF USER_EVIDENCE
   ```

   Save prints the immutable `REF`; recover the active reference from `ai-runner --json status ID` (`active_plan_ref`). The private plan lives in the [delivery volume](delivery.md#storage-and-isolation). Review and approval must cite that same reference. The index and HEAD remain unchanged. A changed plan requires a fresh review and authorization. The private JSON status includes saved snapshots for replay; avoid sharing it without reviewing its contents. After approval, the planning session returns the ID, integration worktree and `$implement-change ID`, then stops without assigning workers or committing the plan. Start a fresh session in that worktree for implementation, using `/implement-change ID` in Claude Code.

2. **Assign implementation.** Read the approved task with `ai-runner plan ID TASK`, then create and register a worker with `ai-runner assign ID NAME CARD` (the card can be omitted for a single-card plan). For an existing claim, use `register-claim ID NAME CARD PATH` after checking ownership. For a single-card plan without a claim, use `worker ID NAME PATH` for an existing worktree. `record` is used after a reviewed implementation commit, whose parent and tree must match the recorded checkpoint and review.

3. **Check and review the integrated code.** Once worker changes are integrated, run project verification and stage the intended integrated change. Record the exact staged tree and evidence, then obtain independent review of that checked tree:

   ```text
   ai-runner check ID CARD TREE EVIDENCE
   ai-runner review ID CARD TREE REVIEWER EVIDENCE
   ```

   `check` captures the selected worker’s uncommitted work in a temporary Git index and requires a nonempty snapshot at the claim’s starting commit. The staged tree must match the clean merge of that snapshot into the current integration HEAD. This requires Git with `merge-tree --write-tree --merge-base` when HEAD has advanced. Conflicts stop the check; release the claim and restart the work from the current HEAD. Snapshot identities are recorded with the check and review. `review` accepts only the checked tree and rejects worker self-review. If verification fails or review finds issues, send the findings for correction and repeat verification and review on the resulting tree.

4. **Fix or replan when needed.** Use `fix` to send failed verification, reviewer findings or human feedback to the fixing step. Before replanning, stop and inspect workers and preserve their changes. In `CHECKED` or `REVIEWED`, run `fix` first; preserve and clear integration changes, then release active claims. Use `replan` when the agreed plan itself needs to change. Replan retains prior evidence. Obtain fresh plan review and approval before continuing with changed scope.

   ```text
   ai-runner fix ID REASON
   ai-runner replan ID REASON
   ```

5. **Verify and accept.** After the implementation is committed and recorded, verify the clean integration `HEAD`, provide a walkthrough, and ask the user to accept that exact commit:

   ```text
   ai-runner verify ID HEAD EVIDENCE
   ai-runner ready ID HEAD WALKTHROUGH
   ai-runner accept ID HEAD USER_EVIDENCE
   ```

   `verify` requires a clean worktree, a reviewed receipt for every card in the approved plan, no active claims or unresolved blocks, and evidence of the integrated checks at the recorded `HEAD`. `ready` captures the walkthrough for that plan and commit. `accept` records the user's decision for the same plan and `HEAD`. Only record a decision the user actually made. If a run created by an older runner is already verified or awaiting review but its handoff events lack a plan reference, rerun the integrated checks and `verify` at the current HEAD, then prepare a new walkthrough with `ready`. Obtain acceptance of that handoff before `accept`.

## Conversation and manual intervention

The agent conversation is where task questions, tradeoffs, plan revisions, delegation and review discussion happen. For an unfinished planning run, resume with `$deliver-task Resume ID` after following the [recovery guidance](delivery.md#recovery). For an approved run, start a fresh execution session with `$implement-change ID` in Codex or `/implement-change ID` in Claude Code, in the recorded integration worktree. The CLI's `resume` command displays the recovery checkpoint and any unanswered question; use `status` to inspect the full planning state and history. Keep the coordinator responsible for integration and state transitions. The CLI does not start background work or automatically run project-specific checks.

When a manual Git operation is required, inspect the branch, `HEAD`, index and status first. The coordinator runs `record` after each manual commit, `check` after staging and testing the integrated change, and `review` after the independent reviewer clears that same tree. Use `git write-tree` to identify the exact index tree for code evidence; use the saved plan reference for plan review and approval. Do not invent reviewer, user or verification evidence. No command pushes, merges or opens a merge request.

## Troubleshooting

- **A command refuses a dirty worktree:** inspect `git status` and stage only intended changes after inspecting the diff. Do not hide unrelated files to force a transition.
- **A tree or parent does not match:** stop and inspect the commit, index and recorded state. If a commit succeeded before its receipt, inspect the commit and status. Repeat only `record` when its direct parent and reviewed tree still match and the receipt is absent. Do not repeat a recorded commit. See [recovery](delivery.md#recovery) before retrying interrupted operations.
- **A run or worktree already exists:** do not recreate or overwrite it. Check `status`, the branch, path, clean state, expected starting commit and owner. Register an orphaned run with `init` only after confirming its state and ownership. Register an existing claim with `register-claim`; use `worker` only for a single-card plan without a claim.
- **The container or state store is unavailable:** check the Docker context and the same `AI_DELIVERY_VOLUME` used by the run. The state commands do not pull images. See [prerequisites and storage](delivery.md#storage-and-isolation).
- **A command lock is stale:** check that both host and container processes have exited, then remove only the reported empty lock directory with `rmdir`. Never remove a live lock.
- **A gate rejects a transition:** compare the current run state and exact tree with the prior approval, check or review. Resolve the cause before repeating the command.

For durable state, data protection, interrupted commands and volume recovery, use the [delivery guide](delivery.md).
