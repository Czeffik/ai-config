# Recover a local runner task

This guide applies to the TypeScript runner and its private host-local SQLite store. Use the same checkout of the runner, Node version, runtime module and store that you used to start the task. The [local delivery guide](../ai-runner/src/interfaces/application/README.md) describes the runtime and checker prerequisites. Existing legacy runs use their original runner and store.

From the runner checkout root, define a command for the private store. Replace the store path and run ID. Copy the exact approved plan reference from status.

```sh
store='/absolute/path/to/private/runner-home'
run='your-run-id'
runner() { bin/ai-runner --home "$store" "$@"; }
runner --json status "$run"
runner --json resume "$run"
ref='sha256:your-approved-plan-reference'
runner --json reconcile "$run" --ref "$ref" --inspect
```

Status shows the recorded HEAD, open question generations, session and budget limits, pending effects, subscriber deliveries and any target hold. Plain `resume` reads the checkpoint. These commands start no model session. If Git differs, a process may still own work or an effect is uncertain, locate the task checkout using the approved plan. Read the target repository and branch in the plan, then set the repository path below.

```sh
runner --json plan "$run"
repository='/absolute/target/repository-from-plan'
git -C "$repository" worktree list --porcelain
```

Match the exact `refs/heads/<target branch>` to its worktree path and compare the reported Git HEAD with the recorded checkpoint. If the match is missing or ambiguous, stop and retain the custody records. Recovery requires the exact recorded checkout. Keep the private store, runtime artifacts, worktrees, refs and reflogs available for inspection. A lost foreground or expired lease can leave an outstanding reservation or effect.

## Answer a question or resume work

For a clarification, copy the question ID and generation from the checkpoint and record your answer. A changed requirement uses `--kind requirement-change` and returns the task to planning. Independent work can continue under its own active approval.

```sh
question='recorded-question-id'
generation='1'
runner resolve-question "$run" "$question" --ref "$ref" \
  --generation "$generation" --kind clarification --answer 'Your answer' --authorize
runner execute "$run" --ref "$ref" --resume --live --authorize
```

Execute resumes an already started approved run. It attempts to restore only the original effects for which the runtime can verify completion. Then it advances eligible work, possibly starting later approved sessions. Inspect status again after it checkpoints. A lost or ambiguous launch, incomplete check observation, or unknown worktree state may require an owner decision. Keep the original reservation and charge evidence. Repeated live starts and manual Git effects can obscure the original effect.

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

## Keep legacy runs on the pinned launcher

For a run started with the original Python runner, preserve that exact checkout revision, original Docker context and named volume, Git repository and worktrees. Continue to let only one writer operate on the run. The new launcher uses a separate store and has no fallback to the old volume. Keep the original checkout alongside the new one and use its absolute launcher path for legacy operations. At `86a64f09254a415a2f90b835dcef5b4f2af6acbe` the legacy launcher is at the repository root. In revisions that relocated the legacy executable it is in `bin/`.

From the exact original integration worktree, use the launcher path and volume recorded when the run started. Legacy `resume` also requires the original approved plan. If the run is still in planning, use legacy `status` and continue planning with its original procedure. When the original Docker context was selected with `DOCKER_HOST`, use that same host and inspect `docker context show` or the explicit connection before proceeding.

```sh
legacy_runner='/absolute/path/to/original-checkout/ai-runner'
legacy_volume='your-original-volume-name'
legacy_id='your-legacy-run-id'
AI_DELIVERY_VOLUME="$legacy_volume" "$legacy_runner" --json status "$legacy_id"
AI_DELIVERY_VOLUME="$legacy_volume" "$legacy_runner" --json resume "$legacy_id"
```

Check the old plan and Git checkpoint against the preserved state before continuing with the original procedure. Restoring that absolute invocation is the rollback route for a legacy run. Keep both stores and all existing worktrees intact. The [frozen evaluator inventory](runner-parity.md#compatibility-inputs-and-distribution-rehearsal) is for tests and historical measurement reproduction.

## Run the offline rehearsal

Use Node 26.15.1, the installed locked dependencies and a reviewed checker image already present in local Docker. Set `AI_RUNNER_CHECKS_IMAGE` to the immutable local image ID. If needed, set `AI_RUNNER_CHECKS_DOCKER_SOCKET` and `AI_RUNNER_CHECKS_DOCKER_EXECUTABLE` to the absolute local paths. From the repository root run:

```sh
npm --prefix ai-runner run build
cd ai-runner
./node_modules/.bin/vitest run tests/component/recovery --maxWorkers=1
```

The rehearsal uses disposable repositories, synthetic SDK turns, SQLite on the local host and Docker checks with networking disabled. The controllable clock advances through the working day between foreground processes. Faults bracket recorded transactions and selected physical Git effects. Simulated time provides no measured day-long soak, machine-sleep or power-loss evidence. Synthetic pricing provides no measured charges. Handoff leaves the synthetic revision awaiting an owner decision.
