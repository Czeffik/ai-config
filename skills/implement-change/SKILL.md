---
name: implement-change
description: Implement an agreed task or stage from a define-task plan or equivalent brief. Deliver small reviewed changes with tests, verification evidence and atomic commits. Use for execution after planning.
---

# Implement an agreed change

The coordinator owns execution, integration, review and commits. Resolve links from the real directory of each file through symlinks. Follow [collaboration](../../rules/collaboration.md) and its reading map in the target project.

## Validate and prepare execution

For `$implement-change ID`, resolve the runner from the real directory of this skill as `../../bin/ai-runner`. Keep the model already selected for this execution session; do not launch or substitute the planning coordinator. Read `"$runner" --json resume ID` and inspect `status` and Git when its recovery checkpoint identifies an uncertain state. Never reinterpret an ID as a brief. Restore an unanswered question and wait for its answer.

For a reviewed commit awaiting its receipt, verify the recorded integration root, branch `codex/delivery-ID`, clean Git state and that HEAD is one direct child of the recorded HEAD with exactly the reviewed tree. If every check passes, run `record ID` once and read `resume ID` again. Never create or amend a replacement commit. For an interrupted claim, inspect its exact path, branch and starting HEAD before using the documented registration procedure. Preserve orphaned paths and edits. A diff or elapsed time does not establish that its writer stopped; confirm ownership before integrating it. Keep independent assignments moving when only one claim is uncertain.

Present the checkpoint to the user. Verify the integration root, branch, HEAD, approved reference and phase before acting. Read `"$runner" --json plan ID TASK` for each selected task and verify its projection belongs to the checkpoint. Reuse recorded receipts and do not assign completed or claimed tasks again. Check each predecessor and its recorded evidence before dispatch; follow a shared link solely for the named dependency. Stop dependent work on missing or conflicting evidence. The recorded approval authorizes execution without another approval. Use the delivery team's worker and reviewer assignments below.

For this delivery run, register isolated workers with `assign ID NAME CARD`. Each worker returns its bounded diff and evidence and exits. Integrate the result in the integration worktree, test the combined tree separately, stage the exact result, and record `check ID CARD TREE EVIDENCE`. Give a fresh independent reviewer the frozen approved agreement, exact staged tree and check evidence; no worker on that tree may review it. Record a pass with `review ID CARD TREE REVIEWER EVIDENCE`. For a finding, record `fix ID REASON` and assign the correction; integrate it, repeat checks and obtain a fresh review. Any change to the checked or reviewed tree requires fresh checks and review. A passing review permits one commit of that exact tree, followed by `record ID`. If interrupted after the commit, inspect status and Git: record the matching clean direct-child commit once; do not make another commit or repeat a recorded transition.

After completing the task, record `verify ID HEAD EVIDENCE` and `ready ID HEAD WALKTHROUGH`, then hand off and exit without waiting for the human. Explicit human acceptance remains necessary before a later `accept ID HEAD USER_EVIDENCE`. Use `replan` when the agreement changes.

Start from the selected card and stage or an equivalent agreed brief. Reuse the scope, exclusions, contracts, scenarios, task order, ownership, approvals and completed reviews. A complete plan can go straight to execution after the checks below. In guided mode agree on any outstanding approach before coding.

1. Check project instructions, current code and actual predecessor results against the agreement. Inspect the branch, staged, unstaged and untracked work. Preserve existing edits. Run relevant baseline checks where practical.
2. Fill in routine execution details such as affected paths, private interfaces, fixtures and local or CI commands. Map agreed scenarios to executable [checks](../../rules/testing.md). Split a card further only when necessary for independently testable assignments. Keep tests with the behavior they cover.
3. If the brief leaves a material gap or binding requirements conflict, reopen only the affected [decision](../../rules/requirements.md). Hold dependent work and continue independent assignments. Check [review scope](../../rules/review-scope.md) for missing reviews, changed decisions or new dependencies between implementers. Obtain required [review](../../rules/review.md) before dependent work.

Before standalone execution resolve `skills.implement-change.roles` through the [selection guide](../../config/agent-tiers.md) and [model settings](../../config/models.json). For a delivery run, resolve worker and reviewer through the delivery team while retaining the current execution session model. Verify the coordinator and pass the selected model and mapped effort for each worker and reviewer. Check actual models and effort where observable. Report unavailable selections and agree on alternatives before substituting. Respect explicit solo requests.

## Dispatch ready assignments

Give each small change to a fresh `implementer`. Point the worker to [one assignment](references/implement-one-assignment.md) and supply only the goal, relevant sources, allowed paths, exclusions, completed prerequisites, contracts, scenarios, commands and expected evidence. With no named role, use a fresh worker on the selected model. For solo execution, follow the same implementation steps yourself and retain coordinator duties. If work stalls, check the failure and correct the brief before retrying.

Parallelize ready independent cards in isolated worktrees, including cards with overlapping paths when their edits can be integrated cleanly. Declare known incompatible concurrent edits with `edit_conflicts`; the runner gives ready cards marked `defines_contract` priority. Integrate and commit one result at a time, and release a dependent task only after verifying its prerequisites in the integrated result.

Implement business decisions and validation in runnable increments. Schedule production adapters separately. **Before connecting any real integration, even a reused one, verify all agreed business scenarios, input classes and boundaries for the current stage with real domain logic and doubles.** This applies even to a request for a single integration card. If evidence is missing, verify within scope or block that integration. For purely technical changes use the affected technical checks directly.

## Review, verify and commit

Inspect every returned diff against the scenarios, boundaries, readability and maintainability. Integrate one coherent result at a time. Verify the integrated version with the affected tests, earlier regression cases and required project checks. After wiring, exercise real adapters and representative complete flows. Include checks that depend on several assignments at their join.

Apply [review scope](../../rules/review-scope.md) to code and maintained documents. Obtain required independent review after checks and before committing. Resolve findings with the author, rerun affected checks and obtain targeted re-review of corrections. For a delivery run, use the fresh review and exact-tree procedure above. Coordinator inspection cannot replace a required independent review.

For each verified change, follow [atomic commits](../../rules/commits.md) unless commits are excluded. Inspect the exact staged diff and ensure the checks pass without unrelated edits. Preserve other work and its staging state. Commit only the reviewed change with its tests and related documentation. Explain what changed and why. Check the resulting commit and working tree. Leave a change uncommitted if isolation, authorization, a required check or review is missing.

Finish when every requested outcome is verified on the integrated result, required reviews and corrections are complete and each authorized change has its own coherent commit. Report outcomes, checks and gaps, review dispositions, observed team and commit IDs. If blocked, identify the affected work, pending edits, missing evidence or decision and what can proceed independently.
