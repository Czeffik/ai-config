# Task-plan format

Match project conventions. A small answer may fit in chat; keep a substantial agreement self-contained and private outside Git unless the user or target project requires a tracked document. Use links and concise bullets for small tasks. Keep each fact in one primary location.

## Plan overview

- Record the agreed purpose, current need, scope, acceptance criteria and constraints, with links to authoritative sources and their revisions. Link architecture, contracts and decision rationale. Keep proposals and unresolved questions in a separate file when present.
- State the planning depth, current stage and any required refinement. Show the execution order from [stage planning](../SKILL.md#order-tasks-within-each-agreed-stage) as a list, table or diagram. Make verification milestones and their prerequisites visible.
- Identify who owns shared contracts, where changes may conflict, which tasks can proceed in parallel and who integrates the results. Settle shared contracts before scheduling parallel consumers.
- For refinement, link the parent and detailed plan in both directions. Update the parent's readiness and next action. Preserve unrelated work and execution evidence.

## Task card

Give the task a descriptive action title. Include the following where applicable.

| Field | What the next agent needs |
| --- | --- |
| Goal and scope | Observable result, contribution to the stage, affected services or components, important exclusions and links to agreed behavior. |
| Prerequisites | Required predecessor results, shared contract owners and links to inputs, outcomes, failures and effects. |
| Acceptance | Checkable success, rejection, boundary and failure cases. Include relevant state changes, outcome events and permitted or forbidden effects. |
| Verification | Real behavior under test, dependency doubles or integration environment, scenarios and expected evidence. Assign [architecture checks](../../../rules/testing.md#architecture-tests) to tasks changing boundaries. Name each dependency checked and how to run automated checks locally and in CI. Flag commands still to be defined. |
| Completion | Documentation changes, required reviews and timing, corrections and evidence to hand off. For experiments, specify what would settle the question even if the outcome is unfavorable. |
| Readiness | Outstanding refinement, approvals, decisions, dependencies, shared work areas and integration responsibility. Distinguish a defined task from one whose predecessors have actually finished. |

## Check the plan

Can each task pass its own acceptance checks using only its declared prerequisites? Move scenarios requiring several parallel results to a joining task or milestone, or declare the missing dependencies.

Can the next agent tell what to do, what to preserve and how to prove completion from the card and its links? Fill any gaps. Record approval and completed work only with evidence. Future tests and reviews remain planned.
