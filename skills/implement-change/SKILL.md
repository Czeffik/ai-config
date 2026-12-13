---
name: implement-change
description: Implement an agreed task or stage from a define-task plan or equivalent brief. Deliver small reviewed changes with tests, verification evidence and atomic commits. Use for execution after planning.
---

# Implement an agreed change

The coordinator owns the plan, contracts, integration, review and commits. An assigned implementer follows **Implement one assignment** only. Resolve links from the real directory of each file through symlinks. Follow [collaboration](../../rules/collaboration.md) and its reading map in the target project.

## Establish the starting point

Read the selected task card, its parent stage, linked agreements and acceptance criteria. Confirm scope, exclusions, approvals and actual predecessor results against the checkout and recorded evidence. An initiative awaiting refinement or a planned check alone cannot establish readiness. Reuse decisions. Raise material gaps under [requirements](../../rules/requirements.md) and continue independent work within scope.

Inspect project instructions, nearby code, public contracts, test fixtures and local and CI commands. Check the branch, staged and unstaged work and untracked files. Preserve existing changes. Run relevant baseline checks where practical so failures can be traced.

Resolve `skills.implement-change.roles` through the [selection guide](../../config/agent-tiers.md) and [model settings](../../config/models.json). Verify the coordinator selection before planning and pass the resolved model explicitly to each implementer and required reviewer. Check actual models where observable. If the client cannot switch sessions, delegate or honor a selection, explain the gap and agree on an alternative before substituting. Respect explicit solo requests.

## Plan the work

Turn the selected scope into a short execution plan. Reuse the existing plan where sufficient. In guided mode agree on the approach before coding.

1. Trace each trigger through calls, decisions and effects to its result. Settle component responsibilities, shared signatures, data, failure and delivery contracts with their owners under [architecture](../../rules/architecture.md) and [engineering](../../rules/engineering.md).
2. Derive concrete scenarios before coding. Specify inputs, state, expected outcomes and required or forbidden effects, including rejections and boundaries. Map each criterion to its [test level](../../rules/testing.md), fixtures, command and expected evidence.
3. Split by independently verifiable behavior. Keep the tests with each change. For example, isolate a validation rule, a port adapter, an HTTP client, a retry decorator and a circuit breaker when each is required and can pass its own checks. Separate handler or listener mapping from domain decisions and broker publication. Give shared contracts one owner. Identify dependencies and who joins the work.
4. Apply [review scope](../../rules/review-scope.md) to the agreement and plan. Obtain required [independent review](../../rules/review.md) before dependent work, including contracts, order and integration ownership for tasks split across dependent implementers.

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
