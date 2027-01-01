# Deliver a task in an agent session

Use [deliver-task](../skills/deliver-task/SKILL.md) to agree on a plan, obtain an independent review and ask the owner to authorize implementation. The skill stops at the planning handoff. To have the CLI plan and execute work in a trusted Git checkout with its own reviews and host checks, use [project tasks](project-tasks.md) instead.

## Start a session

1. [Install the shared skills](installation.md) and start a fresh session in your Git project. Invoke `$deliver-task` in Codex or `/deliver-task` in Claude Code with the brief and intended repository. For a resumed plan, include the saved agreement, review and owner decisions.
2. Agree on the outcome, scope, tradeoffs, checks and constraints. Use the [delivery team settings](../config/agent-tiers.md#select-a-model) for planning and independent review. Resolve blocking findings and review the revised plan before requesting the owner's decision.
3. For standalone work, record the decision with the agreement. Once authorized, invoke [implement-change](../skills/implement-change/SKILL.md) with the agreed task. Inspect the changes, checks and review evidence before accepting the result.

For planning alone, use [define-task](../skills/define-task/SKILL.md). Standalone procedures work without the runner.

## Recovery

For a runner-managed task, use the [project recovery guide](runner-recovery.md#recover-a-project-task). Keep [earlier runs on their original installations](runner-recovery.md#preserve-earlier-runs).

## Evaluate the workflow

Use the runner's [offline tests](ai-runner.md#verify-the-package) for current behavior. See the [evaluation guide](evaluations.md#run-evaluations) for the [Wallet comparison](../tests/evals/experiments/wallet/) and how to define a requested skill comparison. Live evaluations require separate human authorization.
