# Deliver a task in an agent session

Use the standalone [planning](../skills/define-task/SKILL.md) and [implementation](../skills/implement-change/SKILL.md) procedures for a task in your current session. Use the optional local runner when you want durable planning, several independent tasks on one host, controlled execution and an evidence-based handoff.

## Start a session

1. [Install the procedures](installation.md) if you want to invoke them by name. Start a fresh session in your Git project. For Codex, invoke `$deliver-task` with the brief and intended repository. Use `/deliver-task` in Claude Code. Supply an existing run ID only for a deliberate resume.
2. Agree on the task outcome, scope, tradeoffs, checks and constraints. Read the [offline model settings](../config/agent-tiers.md) for role assignments. Use an independent plan reviewer and ask the human to approve the exact plan and authorize implementation.
3. For tracked work, [build the optional runner](ai-runner.md#build-and-preview-models) and save a draft with the exact target. Stop at draft unless a [trusted external integration](ai-runner.md#independent-plan-review-prerequisite) has verified the independent review and recorded the passing receipt. After attaching the receipt and approving the exact plan, the owner can authorize the next manual action or start foreground execution.
4. Inspect the final walkthrough, exact verified HEAD and current evidence. Only the owner accepts. Save any sensitive evidence in private local storage.

Without a built runner, use the direct skill procedure, or stop at the reviewed planning deliverable if the task requires runner evidence. To qualify the CLI before attempting a live role, use the [disposable draft](ai-runner.md#try-a-disposable-draft).

## Storage and isolation

Choose a private, host-local SQLite home outside the runner and target repositories. The default CLI namespace is `~/.ai-runner-v2`. Reopen a task with the same home, account, runner revision and trusted runtime. Use a distinct run ID and owned worktree for each task. Keep a single writer per run; separate runs can execute concurrently on one host. Other mutable resources such as ports and database fixtures need their own isolation. Only use the live runtime and checker explicitly approved for that plan.

Each assignment has its own scope and isolated view. Reviews use read-only evidence. The application owns the local Git operations and executes mandatory checks in disposable offline Docker after a model stops. It can checkpoint a blocked card and keep independent work moving. Ready evidence binds the exact checked HEAD and plan; any new HEAD needs its own trusted evidence. Keep credentials, SQLite files, provider logs and private reports out of Git and role inputs.

## Recovery

Use the [local recovery guide](runner-recovery.md) to review questions, effects, worktree custody, receipts and the current HEAD before continuing. Old operational runs use the [pinned legacy launcher and original Docker volume](runner-recovery.md#keep-legacy-runs-on-the-pinned-launcher). Keep their checkout, environment and evidence available until they finish.

## Evaluate the workflow

Use the local runner's [offline tests](ai-runner.md#verify-the-package) and [recovery rehearsal](runner-recovery.md#run-the-offline-rehearsal) for current behavior. The [historical evaluation workflow](evaluations.md#evaluate-the-delivery-workflow) uses a frozen Python compatibility fixture. Live evaluations require separate human authorization.
