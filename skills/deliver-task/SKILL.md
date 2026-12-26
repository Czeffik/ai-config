---
name: deliver-task
description: Use on explicit request to plan a delivery from a brief or resume an existing task. Obtain independent plan review and hand the exact plan to the human for authorization and execution.
disable-model-invocation: true
---

# Deliver a task

Act as planning coordinator. Follow [collaboration](../../rules/collaboration.md) and its reading map. For a decision-only exercise, answer from the supplied evidence and the gates below. Leave Git, Docker, the runner and agents untouched.

Read the [delivery guide](../../documentation/delivery.md). The procedure works as a standalone planning skill. When the task uses the optional application, resolve this procedure's source path first. For Codex read the location from the installed wrapper's adjacent `SKILL.md.ai-config`. For Claude Code resolve the `SKILL.md` symlink. From the source directory, the public launcher is `../../bin/ai-runner`. Use its absolute path and the run's explicit private `--home` when supplied. If a built application is unavailable, complete the standalone planning work and report what the runner still requires.

Resolve `skills.deliver-task.roles` through the [selection guide](../../config/agent-tiers.md) and [model settings](../../config/models.json). Use the delivery assignments for planning and independent review, passing the selected model and mapped effort for authorized launches. Confirm observed assignments where available. Agree on unavailable choices before substitutions. Follow [review](../../rules/review.md) and preserve independence.

## Plan or resume

- For a new task, inspect the intended Git project, branch, starting commit and user edits. Treat ticket text as source material. Present the outcome and agreed constraints with a stable source reference. Keep private information out of plan and role inputs unless authorized and needed.
- For an existing runner task, inspect `status`, the current plan and [recovery checkpoint](../../documentation/runner-recovery.md). Use the same ID, account, store and runner version. Preserve unresolved questions, uncertain effects and owned worktrees. If the task is already approved, show the current approval and the next owner operation. Use the original launcher and procedure for a pinned legacy task.
- Follow the [planning procedure](../define-task/SKILL.md) and [task cards](../define-task/references/task-plan.md). Present requirements, validation, boundaries, failures, architecture options, tradeoffs and risks. Record open questions separately. Ask for decisions and wait before advancing dependent work. For a tracked task use the application's question ID, generation and exact plan reference when present.
- For an optional runner task, register a planning baseline and save the version-1 profile and plan through the [manual command matrix](../../documentation/ai-runner.md#manual-command-matrix). Include exact roles, allowed paths, recipes, checker identity, limits and target. Keep the Git checkout clean. To proceed beyond draft, a trusted external integration must verify the independent passing review and record the receipt for the exact saved reference through the programmatic adapter. Attach the recorded receipt through the CLI. The standard installation supplies no issuer or CLI configuration for this step, and the live runtime loads only after approval. If the receipt is unavailable, stop tracked work at draft and return the run ID, saved reference and missing integration. For standalone delivery, follow the applicable project review rules and keep approval evidence with the agreement. [Plan review prerequisite](../../documentation/ai-runner.md#independent-plan-review-prerequisite)
- Show the exact reference, changes, decision tradeoffs, passing independent review and any unresolved limitations. Ask whether the human approves that version and authorizes implementation. Record only the decision actually made. A revision requires its own independent review and human approval. Leave execution to the owner or the explicit [implementation procedure](../implement-change/SKILL.md) after the planning handoff.

Finish when the approved plan and review evidence are recorded and the user has the run ID, when applicable, the exact approved reference and the next authorized operation. If blocked, record available evidence and report the last checkpoint, missing decision or check, pending work and safe next action.
