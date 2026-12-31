---
name: implement-change
description: Implement an agreed task or stage from a define-task plan or equivalent brief. Deliver small reviewed changes with tests, verification evidence and atomic commits. Use for execution after planning.
---

# Implement an agreed change

The coordinator owns execution, integration, review and commits. Resolve links from the real directory of each file through symlinks. Follow [collaboration](../../rules/collaboration.md) and its reading map in the target project.

## Validate and prepare execution

For any runner-managed task, even with a brief, preserve the checkpoint and worktrees. Route current tasks to the [operator procedure](../ai-runner/SKILL.md) and older runs to [pinned recovery](../../documentation/runner-recovery.md). Never treat a task ID or its approval as standalone authorization or start a second writer.

<!-- runner:start validate-and-prepare-execution -->
Start from the selected card and stage or an equivalent agreed brief. Reuse the scope, exclusions, contracts, scenarios, task order, ownership, approvals and completed reviews. A complete plan can go straight to execution after the checks below. In guided mode agree on any outstanding approach before coding.

1. Check project instructions, current code and actual predecessor results against the agreement.<!-- runner:end validate-and-prepare-execution --> Inspect the branch, staged, unstaged and untracked work. Preserve existing edits. Run relevant baseline checks where practical.
2. Fill in routine execution details such as affected paths, private interfaces, fixtures and local or CI commands. Map agreed scenarios to executable [checks](../../rules/testing.md). Split a card further only when necessary for independently testable assignments. Keep tests with the behavior they cover.
3. If the brief leaves a material gap or binding requirements conflict, reopen only the affected [decision](../../rules/requirements.md). Hold dependent work and continue independent assignments. Check [review scope](../../rules/review-scope.md) for missing reviews, changed decisions or new dependencies between implementers. Obtain required [review](../../rules/review.md) before dependent work.

Before standalone execution resolve `skills.implement-change.roles` through the [selection guide](../../config/agent-tiers.md) and [model settings](../../config/models.json). Use the agreed delivery assignments when executing within a delivery team. Pass the selected model and mapped effort explicitly when the current standalone task authorizes a delegated launch. Check actual models and effort where observable. Report unavailable selections and agree on alternatives before substituting. Respect explicit solo requests.

## Dispatch ready assignments

Give each small change to a fresh `implementer`. Point the worker to [one assignment](references/implement-one-assignment.md) and supply only the goal, relevant sources, allowed paths, exclusions, completed prerequisites, contracts, scenarios, commands and expected evidence. With no named role, use a fresh worker on the selected model. For solo execution, follow the same implementation steps yourself and retain coordinator duties. If work stalls, check the failure and correct the brief before retrying.

Parallelize ready independent cards in isolated worktrees, including cards with overlapping paths when their edits can be integrated cleanly. Declare known incompatible concurrent edits with `edit_conflicts`. Integrate and commit one result at a time, and release a dependent task only after verifying its prerequisites in the integrated result.

Implement business decisions and validation in runnable increments. Schedule production adapters separately. **<!-- runner:start dispatch-ready-assignments -->Before connecting any real integration, even a reused one, verify all agreed business scenarios, input classes and boundaries for the current stage with real domain logic and doubles.** This applies even to a request for a single integration card. If evidence is missing, verify within scope or block that integration.<!-- runner:end dispatch-ready-assignments --> For purely technical changes use the affected technical checks directly.

## Review, verify and commit

<!-- runner:start review-verify-and-commit -->
Inspect every returned diff against the scenarios, boundaries, readability and maintainability.<!-- runner:end review-verify-and-commit --> Integrate one coherent result at a time. Verify the integrated version with the affected tests, earlier regression cases and required project checks. After wiring, exercise real adapters and representative complete flows. Include checks that depend on several assignments at their join.

Apply [review scope](../../rules/review-scope.md) to code and maintained documents. Obtain required independent review after checks and before committing. Resolve findings with the author, rerun affected checks and obtain targeted re-review of corrections. Coordinator inspection cannot replace a required independent review.

For each verified change, follow [atomic commits](../../rules/commits.md) unless commits are excluded. Inspect the exact staged diff and ensure the checks pass without unrelated edits. Preserve other work and its staging state. Commit only the reviewed change with its tests and related documentation. Explain what changed and why. Check the resulting commit and working tree. Leave a change uncommitted if isolation, authorization, a required check or review is missing.

Finish when every requested outcome is verified on the integrated result, required reviews and corrections are complete and each authorized change has its own coherent commit. Report outcomes, checks and gaps, review dispositions, observed team and commit IDs. If blocked, identify the affected work, pending edits, missing evidence or decision and what can proceed independently.
