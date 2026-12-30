# Recover a runner task

Use this guide for runs created with `ai-runner start`. Keep the original account, runner checkout, Node version, [runtime](../ai-runner/src/interfaces/application/README.md) and private SQLite store. Use the separate procedures below for other workflows.

- [Direct project tasks and version 1 project queues](#recover-a-project-task) use `task status` and `task report`.
- [Historical Java experiments](#inspect-a-stopped-java-experiment) require their original reports or branch journals.
- [Legacy deliveries](#keep-legacy-runs-on-the-pinned-launcher) stay with their original launcher and Docker volume.

## Preserve a registered TypeScript delivery

Identify the run from the original operator's launch record. Match the host, account and UID, absolute checkout and launcher path, full Git revision, Node executable and patch, locked build, runtime module (`AI_RUNNER_RUNTIME` when configured), its dependencies and private artifacts. Keep that installation separate from upgrades. For example, a draft created at `e3ede29bacaa06340382bfaa727e95eb848381cc` uses that checkout's `bin/ai-runner` and Node 26.15.1. Use the actual revision for each run.

Stop all writers first. Preserve the whole private home including `runner.sqlite`, its WAL and any coordination files, plus the original repository, common Git directory, refs, reflogs, indexes and all linked worktrees. Check the original explicit `--home` or recorded default `~/.ai-runner-v2`, owner and permissions before opening it. Stop on missing or conflicting evidence. Never search another store by run ID. SQLite inspection can create or change `-shm` and `-wal`. Retain an untouched snapshot before inspection.

## Inspect the checkpoint

From the preserved TypeScript checkout root with its original Node on PATH, replace the store path and run ID. Both commands below read the saved state without starting sessions. Plain `resume` is read-only for registered deliveries.

```sh
store='/absolute/path/to/private/runner-home'
run='your-run-id'
pinned="$PWD/bin/ai-runner"
runner() { "$pinned" --home "$store" "$@"; }
runner --json status "$run"
runner --json resume "$run"
```

Check the recorded HEAD, open questions, session and budget limits, pending effects, subscriber deliveries and any target hold. Before the first plan is saved (revision zero with no plan history), inspect the writer without a reference.

```sh
runner --json reconcile "$run" --effect supervisor --inspect
```

Once a plan exists, copy its full current reference from status. Inspect the writer and pending effects, then locate the target repository in the plan.

```sh
ref='sha256:your-current-plan-reference'
runner --json reconcile "$run" --ref "$ref" --effect supervisor --inspect
runner --json reconcile "$run" --ref "$ref" --inspect
runner --json plan "$run"
repository='/absolute/target/repository-from-plan'
git -C "$repository" worktree list --porcelain
```

For a run with a task worktree, match the exact `refs/heads/<target branch>` to its path and compare the Git HEAD with the recorded checkpoint. If the match is missing or ambiguous, stop and retain the custody records. Keep the private store, runtime artifacts, worktrees, refs and reflogs available for inspection. A lost foreground or expired lease can leave an outstanding reservation or effect.

### Clear a stopped CLI writer

An interrupted manual command can leave a writer recorded even during planning. Use the supervisor inspection above. If it reports `stopped-no-owner`, there is no writer to clear. For `active-or-unknown`, a null `observation` or any outstanding effects, preserve the records and investigate before taking further action.

Only when the writer is confirmed `stopped`, `outstanding` is empty and the owner authorizes clearing that writer, set the shell variable `observation` to the exact digest from that inspection. Choose the command for the inspected revision.

| Inspected state | Authorized command |
| --- | --- |
| Before the first plan, with `planRef` null | `runner --json reconcile "$run" --effect supervisor --observation "$observation" --authorize` |
| With a saved plan, using its current reference | `runner --json reconcile "$run" --ref "$ref" --effect supervisor --observation "$observation" --authorize` |

Expect `reconciled`, then repeat the [checkpoint inspection](#inspect-the-checkpoint). This clears the recorded writer without replaying the interrupted operation. Check which decision was saved before returning to planning or execution. A rejected or stale digest requires fresh inspection.

## Answer a question or resume work

For an execution question, copy the ID and generation from the checkpoint and supply the actual answer. A clarification can release the blocked card. A changed requirement uses `--kind requirement-change` and returns the task to planning. An active supervisor can process the answer and continue authorized work. For a planning question, use [`decide`](ai-runner.md#manual-command-matrix).

```sh
question='recorded-question-id'
generation='1'
runner resolve-question "$run" "$question" --ref "$ref" \
  --generation "$generation" --kind clarification --answer 'Your answer' --authorize
runner --json status "$run"
```

**Restart only after confirming the prior writer has stopped and the plan is still approved.** The next command can start paid sessions. Use it for an approved reference already started by `execute --live` or `assign --live`. For a [first start](ai-runner.md#start-an-approved-run), omit `--resume`.

```sh
runner execute "$run" --ref "$ref" --resume --live --authorize
```

The runner restores effects whose completion it can verify, then advances eligible work. Inspect status again after it checkpoints. A lost or ambiguous launch, incomplete check observation or unknown worktree state may require an owner decision. Keep the original reservation and charge evidence.

## Inspect an interrupted effect

General inspection with `reconcile --inspect` lists unsettled effect IDs, kinds and states. For an outstanding prelaunch reservation, `status` and `resume` show the card, attempt and generation. The claim ID appears once the runner declares a worktree. A foreground resume can stop with `role-reservation-needs-inspection` before declaration, `worker-reservation-needs-inspection` before registration, or `worker-registration-needs-inspection` after registration. Treat these entries as observations of durable prelaunch state. A live foreground can advance past one of these observations. Check custody and preserve the original reservation.

For a commit whose ref update and pre-commit intent are durable, read `status` and copy the ID from the `effects` entry with target `commit` and state `observed`. Use detailed `--effect EFFECT --inspect` for that ordinary commit. If status lists several observed commits, use detailed inspection to identify the one with the pending intent and exact Git object. The `--effect supervisor` option inspects the writer separately.

```sh
runner --json status "$run"
effect='observed-commit-effect-id-from-status'
runner --json reconcile "$run" --ref "$ref" --effect "$effect" --inspect
```

If inspection supplies an observation digest, confirm the writer and Git state. Then authorize the matching current observation.

```sh
observation='sha256:exact-observation-digest'
runner reconcile "$run" --ref "$ref" --effect "$effect" \
  --observation "$observation" --authorize
```

This records the original exact commit against the approved evidence. A missing digest, unfamiliar tree, or unresolved writer requires owner investigation. A hard termination after the durable ref observation can leave the managed foreground epoch recorded without a stopped local CLI writer witness. In that case the inspection exposes the original commit and reports `active-or-unknown` with a null observation. Retain the checkout, ref and proof. This CLI path cannot authorize the recovery decision until the writer authority is verifiable.

Target synchronization uses the approved policy and updates only the task ref. A stopped sync writer with a matching private witness and reflog can be reconciled on explicit resume. Compare both parent IDs and the current main tip. A target change during review can produce `sync-review-needs-owner` and leave the old task head in place. A resolver question produces `hold-for-owner` and appears with its pinned task and main heads in status. `conflict-limit` leaves the task head in place without starting a resolver when the approved allowance is exhausted. A later handoff can contain a different verification receipt. Review the current verified HEAD and receipt before deciding whether to accept it.

Cleanup requires a receipt linking the exact worker to the incorporated revision, confirmed termination and verified ownership. A pending worktree subscriber can delay cleanup without blocking usage or review. Unfamiliar files, unreadable content and worktree locks can retain an otherwise incorporated worker. Inspect it in place. If Git removed a worker before SQLite recorded the removal, an explicit resume can return a local store error. Use `status` and general `reconcile --inspect` to identify the original `remove-worktree` effect still marked `executing`. Keep the custody record and surviving artifacts together. Acceptance stays blocked while the effect is unsettled.

## Retrieve local evidence

```sh
receipt='receipt-id-from-status'
runner --json evidence "$run" "$receipt"
runner --json report "$run"
runner export "$run" --to '/absolute/path/to/new-private-report.json' --authorize
```

Reports and exports use local evidence and start no model session or external telemetry connection. Inspect the report for the attempt inventory, recorded outcomes and charges. Missing observations remain unknown. Compare the attempt and session identities before using cost totals. The export path must be new and private.

If the required token counts are present and an API equivalent is missing, check `prices` in the same store. An unpriced segment has no rate provenance. Use retained private evidence to identify its model and verified UTC start day. If that day's rate is missing, import a documented copy of the official table from that day and rerun the report. Leave the estimate unknown if the model, date or matching rate cannot be verified. If `prices` reports a conflict, keep the store and rate evidence for owner inspection. [Rate inspection and import commands](ai-runner.md#token-usage-and-api-equivalents)

An interruption can leave a saved SDK stop and no committed usage receipt. The report keeps counters unknown until it can verify both. The `evidence` command above is limited to delivery events and supported check, review, integration and verification records. When authorized to continue delivery, follow the [live resume procedure](#answer-a-question-or-resume-work). The runtime can record the original usage receipt if the retained evidence matches. Rerun the report after the next checkpoint. If delivery must stay stopped or the runtime cannot verify the evidence, retain the partial report, private store and original runtime artifacts for owner inspection.

## Back up and inspect a store

Registered delivery uses `~/.ai-runner-v2` by default. An explicit `--home` selects a separate store. Use a new directory on a local filesystem outside any Git checkout. An authorized `start` can create a store. An existing home must contain a compatible private database owned by the operator.

Use the [store and run variables above](#inspect-the-checkpoint). Replace the backup path with a new directory under an existing private parent. For a disposable example, follow the [draft walkthrough](ai-runner.md#try-a-disposable-draft).

```sh
backup='/absolute/path/to/new-backup'
runner backup --to "$backup" --authorize
"$pinned" --home "$backup" --json status "$run"
```

Expect `backed-up` and the selected destination, then the saved checkpoint for the run. Compare both JSON status results, including the owner, repository, HEAD, revision, reference, history and outstanding effects. Stop on any mismatch. The [SQLite snapshot](../ai-runner/src/infrastructure/sqlite/storage.ts) includes committed write-ahead log (WAL) data for the whole store. Preserve the Git repositories, worktrees, runtime files and other private artifacts separately. Read commands can update SQLite coordination files while leaving the database contents and schema unchanged.

Before using the copy for recovery, stop all writers for the affected runs and preserve the original store and WAL. Select the backup with `--home` and repeat the [checkpoint inspection](#inspect-the-checkpoint) against the actual Git state. If effects may have occurred since the snapshot, keep execution stopped until you can account for them. Never run both copies against the same worktrees. A missing run, owner mismatch or unsupported schema requires investigation. The CLI does not fall back to another store.

## Recover a project task

From the original target project root, inspect with the [project task launcher](project-tasks.md#inspection-and-recovery) and the original private store. Replace the paths and task ID with values from that task. These inspection commands require no model or Docker access.

```sh
runner='/absolute/path/to/ai-config/bin/ai-runner'
store='/absolute/path/to/private/task-store'
task='your-task-id'
"$runner" --home "$store" --json task status "$task"
"$runner" --home "$store" --json task report "$task"
```

A project task `blocked` after execution began is terminal even with `pending: null`. Preserve the checked tree and [resolve the review question](project-tasks.md#resolve-review-questions) before planning a new task. A missing probe or disputed finding does not authorize another writer.

For a direct task with `pending: null`, inspect the saved phase, stop, exact reference and remaining limits. When the interrupted effect is accounted for, an authorized owner may use `task resume ID --live` for a confirmed stop in a resumable phase. Add `--trust-project` for execution. A failed setup can be retried only through an explicit resume after inspecting its report. Resume can use credits and consumes further reserved call slots when it starts roles.

For a nonempty `pending` effect, find its `reserved` event in the full report. It identifies the resource, expected head and tree, step, attempt and reference. Preserve the private database and artifacts under that task directory. Preserve the task branch, worktree, index, reflog and Git objects. Compare the saved intent to the actual worktree and process state before deciding what to recover.

- For a writer, locate the `view-<resource>-<index>` projection and its `-codex` sibling if present. Keep the candidate private and verify the writer and its process group have stopped. The saved plan has the exact editable paths and pinned governing revision.
- For a check or setup, inspect `source-<resource>` and Docker containers named `ai-runner-<resource>` and `ai-runner-<resource>-probe` on the same local daemon. Compare the full IDs, `ai-runner.project-check` labels and state to the reservation before any cleanup. Docker may have accepted create before the client lost its reply. A present container or an output line alone establishes no result.
- For staging or ref advancement, compare the reserved parent and tree to the task worktree index, branch ref and reflog. During commit, the reservation also records the intended subject. Preserve the exact observed commit if the ref advanced. Inspect the ref without starting a second commit.

The CLI keeps an unsettled reservation for inspection and rejects subsequent effects on that task. Preserve the checkpoint even if a process or container is gone. Once the owner has reconciled the actual effects, a new task from a known safe commit is the continuation path when the original checkpoint stays unsettled. Keep the original artifacts for rollback or comparison.

### Keep version 1 project queues on their original launcher

Current `task status` and `task report` can inspect version 1 project records. The full report preserves `legacyQueue`. Use the original checkout and launcher for any continued execution. For records from the pre-direct baseline, that revision is `4e76425c0378c80f1f4cdb8a08529f15133a7674`. Use a separate checkout built with its own locked dependencies and pinned Node. Preserve the original project, private store, task branch, worktree, approval and recorded environment. Keep only one writer on that store and branch. Version 1 uses the original version's host-execution policy.

```sh
legacy='/absolute/path/to/original-ai-config-checkout'
git -C "$legacy" rev-parse HEAD
"$legacy/bin/ai-runner" --home "$store" --json task status "$task"
"$legacy/bin/ai-runner" --home "$store" --json task report "$task"
```

Compare the printed launcher revision to the record's original revision before following the [pinned project recovery guide](https://github.com/czeffik/ai-config/blob/4e76425c0378c80f1f4cdb8a08529f15133a7674/documentation/project-tasks.md#inspection-and-recovery). Restoring that exact invocation is the rollback route for those queues. Registered delivery's original Python launcher uses a different store and procedure below.

## Inspect a stopped Java experiment

Use the original terminal transcript or operator inventory to find the account, host, absolute launcher and target paths, launch revision, Node executable, locked build, local image ID, selected home and printed report or task ID. Keep the private files, original Git objects and linked worktrees together. Stop writers and exclude other tools before taking a consistent private copy. Never rebuild over the preserved installation. If the identity or revision is uncertain, stop here.

On the original host, set `legacy` to the recorded ai-config root and `repo` to the target root. Compare the following observations with those records. The Git revision alone cannot authenticate a modified build. Verify the saved executable and runtime inventory as well.

```sh
id -u
hostname
git -C "$legacy" rev-parse HEAD
cat "$legacy/ai-runner/.nvmrc"
command -v node
node --version
git -C "$repo" rev-parse --show-toplevel HEAD
git -C "$repo" rev-parse --path-format=absolute --git-common-dir
git -C "$repo" worktree list --porcelain
```

### In-place changes

Use the exact printed `~/.ai-runner-local-*/report.json` path, even with a custom store. Inspect it privately alongside `summary.txt`, `changes.patch`, `review-history.json` and `review-history.txt` where present. Compare the approved scope, reviewed references, pending attempts, checks and last verified candidate with the actual checkout. For example, a declined plan can leave a stopped report with `approved: false` and no implementation. An interrupted write may leave only partial history or edits. A missing report proves neither success nor absence of changes. Preserve uncommitted and new files. There is no branch journal to resume for this mode.

### Linked Java branches

Run pinned branch inspection only against the original physical checkout, store, journal directory and registered linked worktree. The reservation checks the journal directory's identity, including its device and inode. Even a byte-identical copy can fail that check. Use ordinary backup copies for manual file inspection only. Never edit custody evidence to match a copy.

Use the original unsuffixed home for the pinned launcher. The default `$HOME/.ai-runner-v2` selects `~/.ai-runner-v2-local` for branch evidence. A custom `--home /absolute/store` selects `/absolute/store-local`. Set `store` and `id` to the recorded unsuffixed path and exact task ID. Verify ownership and compare `$store-local/$id/journal.json`, the linked checkout under `$store-local/worktrees/$id`, its Git registration, starting commit, branch ref and the reservation in the Git common directory's `ai-runner-local/$id.json`. Preserve the writer databases and any coordination files with them.

Only after matching those records, use the original build for offline inspection.

```sh
"$legacy/bin/ai-runner" --home "$store" --json local-status "$id"
```

Check the task ID, writer, active role, pending work, verification and refs. An interrupted implementer can leave a stopped, unverified branch. A missing journal, ownership mismatch, changed registration, unexpected commit or uncertain effect requires manual inspection. Never infer permission to retry from a stopped process or an empty listing.

Keep reconciliation separate. On the original version, `local-recover` can write the journal, `local-resume` can launch paid sessions and change Git, and interactive `local-integrate` can advance main. Follow that revision's authorization and maintenance-window procedure only after settling ownership and effects. Never recreate, remove or replay a reservation to make inspection succeed.

## Keep legacy runs on the pinned launcher

A Python delivery belongs to its original account, launcher path and revision, Docker endpoint and named volume. Preserve the target repository, common Git directory, refs, worktrees, saved plan, reviews and approval evidence. Keep all writers stopped and retain a consistent offline snapshot. The [frozen evaluator](../tests/evals_runner/legacy_runtime/inventory.json) is only for historical measurements.

### Verify custody before any legacy invocation

1. Recover the exact launch settings from independent operator records. Check the original absolute path and full Git revision. At `86a64f09254a415a2f90b835dcef5b4f2af6acbe` the executable is `ai-runner` at the repository root. Other revisions may use `bin/`. Keep its adapter, Python source and locally recorded image ID together.
2. Select the recorded Docker context **or** explicit `DOCKER_HOST`. Eliminate conflicting overrides. For a context compare the endpoint from `docker context inspect` with the record. Check the effective daemon ID with `docker info --format '{{.ID}}'`, the original image with `docker image inspect python:3.12-slim` for this revision, and the exact existing volume with `docker volume inspect "$legacy_volume"`. Match the recorded driver, creation and ownership evidence. A context name or volume name alone is insufficient.
3. Check independent inventory binding the run ID to that volume and repository. No mount is a safe existence test. Docker can create a missing named volume, even with a read-only mount. Require exclusive control against replacement and repeat the identity checks immediately before use. Verify that every observation succeeded. For example, only a successful `docker ps -q --filter volume="$legacy_volume"` with empty output excludes running containers using that volume. Check host writers separately. If anything is missing, unverified or conflicting, stop before mounting or invoking the launcher.
4. Verify the stopped snapshot on a private copy without writes. For this revision compare `runs.payload` for the exact ID in `runs.sqlite3` with the recorded ID, `config_revision`, integration root, base, HEAD and approved reference if present. For a quiescent complete database without a journal or WAL, use SQLite URI mode `mode=ro&immutable=1`. Otherwise retain all sidecars and obtain a consistent snapshot with the storage owner before proceeding. Match the linked integration root, branch `codex/delivery-ID`, HEAD, workers and claims with the preserved Git state. Stop on ambiguity.

### Inspect the Python checkpoint

Rehearse only on a verified, existing disposable volume copy with the original writers stopped. Repeat the checks above for the copy, including its provenance and endpoint. Isolate a disposable copy of the repository, common Git directory and every worktree at the **recorded absolute paths** in a separate environment. Verify that all linked Git paths resolve inside the copy and cannot reach the originals. Run from the copied integration root. If you cannot isolate the paths, stop at offline inspection. At this revision even `status` and `resume` open writable SQLite transactions and can initialize metadata. Resume follows the stored Git paths and runs `git write-tree` and `git status`, which can update the index or object store. Preserve the original before allowing any such access.

```sh
legacy_runner='/absolute/path/to/preserved/ai-runner'
legacy_volume='verified-existing-copy-name'
legacy_id='recorded-run-id'
AI_DELIVERY_VOLUME="$legacy_volume" "$legacy_runner" --json status "$legacy_id"
```

For `PLANNING`, inspect status and stop. No execution checkpoint exists. For an approved plan, compare the saved plan and the active, reviewed and approved references with the original evidence. Only after they agree, inspect the execution checkpoint on that same isolated copy.

```sh
AI_DELIVERY_VOLUME="$legacy_volume" "$legacy_runner" --json plan "$legacy_id"
AI_DELIVERY_VOLUME="$legacy_volume" "$legacy_runner" --json resume "$legacy_id"
```

A checkpoint grants no authority to restart work. Preserve uncertain effects for manual inspection. For separately authorized continuation return to the original revision's procedure, repeat the custody checks and select exactly one authoritative volume and writer. Never alternate stores or run two writers against the same checkout.

## Run the offline rehearsal

Use Node 26.15.1, the installed locked dependencies and a reviewed checker image already present in local Docker. Set `AI_RUNNER_CHECKS_IMAGE` to the immutable local image ID. If needed, set `AI_RUNNER_CHECKS_DOCKER_SOCKET` and `AI_RUNNER_CHECKS_DOCKER_EXECUTABLE` to the absolute local paths. From the repository root run:

```sh
npm --prefix ai-runner run build
cd ai-runner
./node_modules/.bin/vitest run tests/component/recovery --maxWorkers=1
```

The rehearsal uses disposable repositories, synthetic SDK turns, SQLite on the local host and Docker checks with networking disabled. The controllable clock advances through the working day between foreground processes. Faults bracket recorded transactions and selected physical Git effects. Simulated time provides no measured day-long soak, machine-sleep or power-loss evidence. Synthetic pricing provides no measured charges. Handoff leaves the synthetic revision awaiting an owner decision.
