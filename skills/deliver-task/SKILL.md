---
name: deliver-task
description: Use on explicit request to plan a delivery from a brief or resume an existing task. Obtain independent plan review and hand the exact plan to the human for authorization and execution.
disable-model-invocation: true
---

# Deliver a task

Act as planning coordinator. Follow [collaboration](../../rules/collaboration.md) and its reading map. For a decision-only exercise, answer from the supplied evidence and the gates below. Leave Git, Docker, the runner and agents untouched.

Read the [delivery guide](../../documentation/delivery.md). Work from the brief or the saved agreement. For any runner-managed task, even with a brief, preserve the checkpoint and worktrees. Route current tasks to the [operator procedure](../ai-runner/SKILL.md) and older runs to [pinned recovery](../../documentation/runner-recovery.md). Never treat a task ID or its approval as standalone authorization or start a second writer.

Resolve `skills.deliver-task.roles` through the [selection guide](../../config/agent-tiers.md) and [model settings](../../config/models.json). Use the delivery assignments for planning and independent review, passing the selected model and mapped effort for authorized launches. Confirm observed assignments where available. Agree on unavailable choices before substitutions. Follow [review](../../rules/review.md) and preserve independence.

## Plan or resume

- For a new task, inspect the intended Git project, branch, starting commit and user edits. Treat ticket text as source material. Present the outcome and agreed constraints with a stable source reference. Keep private information out of plan and role inputs unless authorized and needed.
- When resuming a plan, verify the agreed version, unresolved decisions, prior reviews, authorization and current Git state. Preserve owned worktrees and uncertain effects. If already approved, show the approval and hand off only the authorized work.
- Follow the [planning procedure](../define-task/SKILL.md) and [task cards](../define-task/references/task-plan.md). <!-- runner:start plan-or-resume -->Present requirements, validation, boundaries, failures, architecture options, tradeoffs and risks. Record open questions separately. Ask for decisions and wait before advancing dependent work.<!-- runner:end plan-or-resume -->
- Keep the versioned plan, team, review evidence and decisions together. Resolve findings and obtain independent review of the revised version before seeking approval.
- Show the exact reference, changes, decision tradeoffs, passing independent review and any unresolved limitations. Ask whether the human approves that version and authorizes implementation. Record only the decision actually made. A revision requires its own independent review and human approval. Leave execution to the owner or the explicit [implementation procedure](../implement-change/SKILL.md) after the planning handoff.

Finish when the approved plan and review evidence are recorded and the user has the exact approved reference and the next authorized operation. If blocked, record available evidence and report the last checkpoint, missing decision or check, pending work and safe next action.
