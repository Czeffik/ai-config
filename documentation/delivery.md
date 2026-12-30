# Deliver a task in an agent session

Use [deliver-task](../skills/deliver-task/SKILL.md) to agree on a plan, obtain an independent review and ask the owner to authorize implementation. The skill stops at the planning handoff. To have the CLI plan and execute work in a trusted Git checkout with its own reviews and host checks, use [project tasks](project-tasks.md) instead.

## Start a session

1. [Install the shared skills](installation.md) and start a fresh session in your Git project. Invoke `$deliver-task` in Codex or `/deliver-task` in Claude Code with the brief and intended repository. Supply a registered run ID only to resume that run.
2. Agree on the outcome, scope, tradeoffs, checks and constraints. Use the [delivery team settings](../config/agent-tiers.md#select-a-model) for planning and independent review. Resolve blocking findings and review the revised plan before requesting the owner's decision.
3. For standalone work, record the decision with the agreement. Once authorized, invoke [implement-change](../skills/implement-change/SKILL.md) with the agreed task. Inspect the changes, checks and review evidence before accepting the result.

For planning alone, use [define-task](../skills/define-task/SKILL.md). Standalone procedures work without the runner.

## Registered delivery

Choose registered delivery when you need a saved plan, isolated assignments, mandatory offline Docker checks and a handoff tied to a specific Git revision. [Build the runner](ai-runner.md#build-and-preview-models) and [try a disposable draft](ai-runner.md#try-a-disposable-draft) first.

A fresh installation stops at draft. A [trusted external integration](ai-runner.md#independent-plan-review-prerequisite) must record a passing independent review for the saved plan. Attach that receipt before asking the owner to approve the exact reference. Execution also needs a [separately configured runtime](ai-runner.md#prepare-for-live-delivery) and explicit authorization. Use the [manual or foreground commands](ai-runner.md#start-an-approved-run) to continue. Only the owner accepts the verified HEAD.

## Storage and isolation

Use a private [registered delivery store](runner-recovery.md#back-up-and-inspect-a-store) outside the runner and target repositories. Keep one writer per run. Separate runs can share a host with distinct IDs, owned worktrees and isolated resources such as ports and database fixtures. Keep credentials, SQLite files, provider logs and private reports out of Git and role inputs.

## Recovery

[Inspect the checkpoint](runner-recovery.md) before resuming a registered run. Keep [legacy runs on their pinned launcher and original Docker volume](runner-recovery.md#keep-legacy-runs-on-the-pinned-launcher). For `ai-runner task`, follow [project task recovery](project-tasks.md#inspection-and-recovery).

## Evaluate the workflow

Use the runner's [offline tests](ai-runner.md#verify-the-package) and [recovery rehearsal](runner-recovery.md#run-the-offline-rehearsal) for current behavior. The [historical evaluation workflow](evaluations.md#evaluate-the-delivery-workflow) uses a frozen Python compatibility fixture. Live evaluations require separate human authorization.
