# Recover a runner task

## Recover a project task

Use the original project and private store. From the target project root, replace the paths and task ID below. The [built launcher](ai-runner.md#build-and-preview-models) reads the checkpoint without model or Docker access.

```sh
runner='/absolute/path/to/ai-config/bin/ai-runner'
store='/absolute/path/to/private/task-store'
task='your-task-id'
"$runner" --home "$store" --json task status "$task"
"$runner" --home "$store" --json task report "$task"
```

A project task `blocked` after execution began is terminal even with `pending: null`. Preserve the checked tree and [resolve the review question](project-tasks.md#resolve-review-questions) before planning a new task. A missing probe or disputed finding does not authorize another writer.

If `pending` is null, inspect the saved phase, stop reason, exact reference and remaining limits. When the interrupted effect is accounted for, an authorized owner may use `task resume ID --live` for a confirmed stop in a resumable phase. Add `--trust-project` for execution. A failed setup can be retried only through an explicit resume after inspecting its report. Resume can use credits and consumes further reserved call slots when it starts roles.

For a Docker stop with `pending: null`, check the phase and the private report before resuming.

- In `test-draft`, `implementing` or `correcting`, a readiness refusal leaves the next role unreserved. Planning and previous calls may already have used credits.
- In `setup` or `checking`, a `notStarted` event after the matching reservation confirms that no container creation was attempted for that command and temporary resources were cleaned up. The refusal counts as neither a result nor a correction. For example, if the first check passed and the second could not start, resume starts with the second check on the same candidate and attempt. It keeps completed setup, the writer's work and the first result.

Restore the reported prerequisite, including the exact approved local image. Keep the same launcher, project, store and task worktree. Resume the approved task explicitly and check the report for the next result.

```sh
"$runner" --home "$store" task resume "$task" --live --trust-project
"$runner" --home "$store" --json task report "$task"
```

For a nonempty `pending` effect, find its `reserved` event in the full report. It identifies the resource, expected head and tree, step, attempt and reference. Preserve the private database and artifacts under that task directory. Preserve the task branch, worktree, index, reflog and Git objects. Compare the saved intent to the actual worktree and process state before deciding what to recover.

- For a writer, locate the `view-<resource>-<index>` projection and its `-codex` sibling if present. Keep the candidate private and verify the writer and its process group have stopped. The saved plan has the exact editable paths and pinned governing revision.
- For a check or setup, inspect `source-<resource>` and Docker containers named `ai-runner-<resource>` and `ai-runner-<resource>-probe` on the same local daemon. Compare the full IDs, `ai-runner.project-check` labels and state to the reservation before any cleanup. Docker may have accepted create before the client lost its reply. A probe that failed to start can follow a completed project command. Neither case permits automatic replay. A present container or an output line alone establishes no result.
- For staging or ref advancement, compare the reserved parent and tree to the task worktree index, branch ref and reflog. During commit, the reservation also records the intended subject. Preserve the exact observed commit if the ref advanced. Inspect the ref without starting a second commit.

An unsettled reservation prevents further effects on that task. Preserve the checkpoint even if a process or container is gone. Once the owner accounts for the actual effects, work can continue in a new task from a known safe commit. Keep the original checkpoint and artifacts for investigation.

## Preserve earlier runs

For tasks with an unsupported snapshot, the current launcher reports `Unsupported task snapshot format. Use the launcher that created it.` Earlier execution modes also require their original launchers. Use the original build or recover its exact revision and prerequisites from Git history and the operator's records.

Preserve the original account, launcher, private store and sidecars, approvals, Git repository, refs and worktrees. Keep the original Docker daemon, image and volume where applicable. Stop all writers before taking a consistent private copy. Keep execution stopped when ownership or the outcome of an earlier effect is uncertain.
