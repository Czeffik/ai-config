---
name: implement-change
description: Implement an agreed task or stage from a define-task plan or equivalent brief. Deliver small reviewed changes with tests, verification evidence and atomic commits. Use for execution after planning.
---

# Implement an agreed change

The coordinator owns execution, integration, review and commits. An assigned implementer follows **Implement one assignment** only. Resolve links from the real directory of each file through symlinks. Follow [collaboration](../../rules/collaboration.md) and its reading map in the target project.

## Validate and prepare execution

Start from the selected card and stage or an equivalent agreed brief. Reuse the scope, exclusions, contracts, scenarios, task order, ownership, approvals and completed reviews. A complete plan can go straight to execution after the checks below. In guided mode agree on any outstanding approach before coding.

1. Check project instructions, current code and actual predecessor results against the agreement. Inspect the branch, staged, unstaged and untracked work. Preserve existing edits. Run relevant baseline checks where practical.
2. Fill in routine execution details such as affected paths, private interfaces, fixtures and local or CI commands. Map agreed scenarios to executable [checks](../../rules/testing.md). Split a card further only when necessary for independently testable assignments. Keep tests with the behavior they cover.
3. If the brief leaves a material gap or binding requirements conflict, reopen only the affected [decision](../../rules/requirements.md). Hold dependent work and continue independent assignments. Check [review scope](../../rules/review-scope.md) for missing reviews, changed decisions or new dependencies between implementers. Obtain required [review](../../rules/review.md) before dependent work.

Before execution resolve `skills.implement-change.roles` through the [selection guide](../../config/agent-tiers.md) and [model settings](../../config/models.json). Verify the coordinator and pass each selected worker or reviewer model explicitly. Check actual models where observable. Report unavailable selections and agree on alternatives before substituting. Respect explicit solo requests.

## Dispatch ready assignments

Give each small change to a fresh `implementer`. If the client has no named role, pass **Implement one assignment** to a fresh worker on the selected model. Include the goal, source links, allowed paths and exclusions, completed prerequisites, contracts, scenarios, test commands and expected evidence. Resolve design decisions before dispatch. If an assignment stalls, inspect the failure and narrow or correct the brief before retrying.

Parallelize only independent work with isolated edits and checks. Serialize shared files, wiring and commits. Release a dependent task only after verifying its prerequisites in the integrated result.

Implement business decisions and validation in runnable increments. Schedule production adapters separately. **Before connecting any real integration, even a reused one, verify all agreed business scenarios, input classes and boundaries for the current stage with real domain logic and doubles.** This applies even to a request for a single integration card. If evidence is missing, verify within scope or block that integration. For purely technical changes use the affected technical checks directly.

## Implement one assignment

- Read the brief, project instructions and applicable sections from [collaboration](../../rules/collaboration.md). Inspect the target code and existing edits. Stay within the assigned paths and contract. Return conflicts, missing decisions or broader changes to the coordinator. Do not delegate, stage or commit.
- Add or update tests at the [affected levels](../../rules/testing.md). Where useful, write a failing scenario against the agreed interface first and confirm why it fails. Implement the smallest complete behavior. In a domain assignment, declare the minimal ports and use doubles in tests. Leave production port implementations to adapter assignments.
- Run focused tests during development, then affected regression and architecture checks. Never weaken a scenario to make it pass.
- Review the diff for [clarity](../../rules/clean-code.md). Make business intent, effect order and failures visible in names and short, cohesive operations. Refactor before adding explanatory comments. Reserve comments for non-obvious constraints and required test labels. Update affected [documentation](../../rules/documentation.md) with the business reason and consequences.
- Rerun affected checks after edits. Return the changed paths, behavior, test results with commands, outstanding risks and any blockers. Supply the actual diff or its location for review.

## Review, verify and commit

Inspect every returned diff against the scenarios, boundaries, readability and maintainability. Integrate one coherent result at a time. Verify the integrated version with the affected tests, earlier regression cases and required project checks. After wiring, exercise real adapters and representative complete flows. Include checks that depend on several assignments at their join.

Apply [review scope](../../rules/review-scope.md) to code and maintained documents. Obtain required independent review after checks and before committing. Resolve findings with the author, rerun affected checks and obtain targeted re-review of corrections. Coordinator inspection cannot replace a required independent review.

For each verified change, follow [atomic commits](../../rules/commits.md) unless commits are excluded. Inspect the exact staged diff and ensure the checks pass without unrelated edits. Preserve other work and its staging state. Commit only the reviewed change with its tests and related documentation. Explain what changed and why. Check the resulting commit and working tree. Leave a change uncommitted if isolation, authorization, a required check or review is missing.

Finish when every requested outcome is verified on the integrated result, required reviews and corrections are complete and each authorized change has its own coherent commit. Report outcomes, checks and gaps, review dispositions, observed team and commit IDs. If blocked, identify the affected work, pending edits, missing evidence or decision and what can proceed independently.
