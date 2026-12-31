# Task-plan format

Match project conventions and follow [shared requirements](../../../rules/requirements.md#shared-requirements) for agreement content and storage. A small answer may fit in chat. Use links and concise bullets for small tasks. Keep each fact in one primary location.

For a multi-card plan, give humans a map of the work, make each card directly addressable, and keep shared integration notes available on demand. A one-card job can use one document. Choose locations for the current project rather than assuming a fixed runtime path. Assign a worker its card, not a copy of the parent plan. Each conditional link must name the question its target answers.

## Plan overview

- Record the agreed purpose, current need, scope, acceptance criteria and constraints, with links to authoritative sources and their revisions. Link architecture, contracts and decision rationale. Keep proposals and unresolved questions in a separate file when present.
- State the planning depth, current stage and any required refinement. Show the execution order from [stage planning](../SKILL.md#order-tasks-within-each-agreed-stage) as a list, table or diagram. Make verification milestones and their prerequisites visible.
- Record common constraints once and link them from the cards. Name the integration owner and shared files, who owns shared contracts, where changes may conflict and which tasks can proceed in parallel. Detail interfaces only where another card depends on them. Settle shared contracts before scheduling parallel consumers.
- For refinement, link the parent and detailed plan in both directions. Update the parent's readiness and next action. Preserve unrelated work and execution evidence.

## Task card

Give each card a descriptive action title and one independently checkable change. Include the following, linking shared decisions and constraints rather than repeating them.

| Field | What the next agent needs |
| --- | --- |
| Goal and scope | Repository and base revision, observable result, contribution to the stage, files or areas to edit, exclusions and links to relevant agreed decisions and behavior. |
| Prerequisites | The exact required predecessor results and where to find their evidence, shared contract owners and links to inputs, outcomes, failures and effects. |
| Acceptance | Checkable success, rejection, boundary and failure cases, with examples where useful. Include relevant state changes, outcome events and permitted or forbidden effects. |
| Verification | Real behavior under test, dependency doubles or integration environment, scenarios, check command and expected evidence. Assign [architecture checks](../../../rules/testing.md#architecture-tests) to tasks changing boundaries. Name each dependency checked and how to run automated checks locally and in CI. Flag commands still to be defined. |
| Completion | Documentation changes, required reviews and timing, corrections and evidence to hand off. For experiments, specify what would settle the question even if the outcome is unfavorable. |
| Readiness | Outstanding refinement, approvals, decisions, dependencies, shared work areas and integration responsibility. Distinguish a defined task from one whose predecessors have actually finished. |

## Check the plan

<!-- runner:start check-the-plan -->
Can each task pass its own acceptance checks using only its declared prerequisites? Neither parallel consumer should require the other. Move scenarios requiring several parallel results to a joining task or milestone with those results as prerequisites.
<!-- runner:end check-the-plan -->

Give a reader the consumer card alone. Can they identify what to change and how to verify it without traversing the parent, reading siblings, prior chat or a full log? Does a shared-contract ambiguity lead directly to one named section that answers it? Require an identifiable starting point, bounds, observable success and failure, and a named recipient for blockers. A card that depends on prior conversation or lacks these details stays blocked until the gaps are resolved. Verify each required predecessor result before assignment; a complete card is not automatically ready. Hold only the branch affected by a pending decision and allow independent ready work to proceed. Check relative links. Record approval and completed work only with evidence. Future tests and reviews remain planned.
