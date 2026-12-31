---
name: define-task
description: Turn an initiative or source material into an agreed implementation plan with actionable tasks. Use for new task definitions or refinement of selected services. Stop before implementation or experiments.
---

# Define tasks for implementation

Investigate and plan only. A small answer may fit in chat. For a substantial task, leave a self-contained agreement another agent can use without the conversation. Keep working plans and task records outside Git unless the user or target project requires a tracked document. Even after approval, leave implementation, PoCs, provisioning and execution by workers to a separate request.

Resolve links from each file's real directory through symlinks. Follow [collaboration](../../rules/collaboration.md) and its reading map, starting with [requirements](../../rules/requirements.md). Reuse applicable sections and decisions.

## Choose the scope and depth

<!-- runner:start choose-the-scope-and-depth -->
Inspect project instructions, supplied material, approved plans, relevant code and contracts. Establish the outcome, exclusions, constraints, affected systems and stage to plan. Distinguish the current stage from later roadmap items.<!-- runner:end choose-the-scope-and-depth --> In guided mode, propose a small work map of user-visible outcomes, their suggested order and what can ship first, respecting the user’s stated priorities. Surface the most consequential open choice and let the user reorder, split or remove an outcome before detailed design. Keep executor internals open until the relevant outcome is refined.

- **Initiative across systems** — Define service responsibilities, observable outcomes, contracts, dependencies, stages and cross-service verification. Leave internal design for refinement.
- **Selected services** — Cover flows, component responsibilities, ports, data and effect contracts, adapters and verification. Specify types or interfaces only where coordination depends on them.
- **Refinement** — Start from the parent task and approved sources. Expand only the selected scope at the required depth. Preserve external dependencies, exclusions and unaffected decisions.

Work directly by default. For independent service refinements, optionally delegate a [bounded planning assignment](references/plan-one-service.md) to a fresh `planner`. For standalone planning with delegation, resolve `skills.define-task.roles` through the [selection guide](../../config/agent-tiers.md) and [model settings](../../config/models.json). Within `deliver-task`, use the delivery team's resolved planner assignment. Pass the selected model and mapped effort. Send the parent card, relevant sources, fixed contracts, exclusions and open questions. Reconcile proposals and dependencies centrally. The coordinator owns decisions with the user, edits to the shared plan and review.

## Resolve decisions that affect the plan

Reuse agreements in either working mode, including when the user reprioritizes outcomes. In direct mode proceed when authoritative sources settle the question; a settled request needs no new approval gate. In guided mode, first summarize the desired outcome, how the user will recognize it and the main constraint, reusing supplied decisions. Ask only about a material gap. Establish expected progress and the user’s role and intervention before discussing mechanisms such as persistence or command syntax. Address one topic at a time in small groups of related questions. Ask a single question when the answer determines what comes next. Explain options and consequences with concrete scenarios and recommend a supported choice.

<!-- runner:start resolve-decisions-that-affect-the-plan -->
1. Establish agreed behavior and acceptance. Check who acts, what changes, what must never happen and which boundary, rejection or repeat cases matter. Record decisions as they are made under [documentation](../../rules/documentation.md). Keep proposals and open questions separate.<!-- runner:end resolve-decisions-that-affect-the-plan -->
2. Apply [architecture](../../rules/architecture.md) and [engineering](../../rules/engineering.md) at the chosen depth. Use [clean code](../../rules/clean-code.md) for internal responsibilities and state. Resolve ownership, contracts and failure behavior. Obtain workload, timing, availability and recovery requirements where they change the design. Document consequential choices, tradeoffs and the limits of deferred design.
3. If a decision needs an experiment, define the question, scope, measurements, evidence needed and dependent tasks. Block only the affected work. Leave the result open.

## Order tasks within each agreed stage

Refine the chosen stage first, then use the [task-plan format](references/task-plan.md) and [testing rules](../../rules/testing.md) for affected boundaries. Turn its outcome into cards with one independently checkable change each. Record shared constraints once, name the integration owner and shared files, and specify shared interfaces only where another card depends on them. Give parallel consumers the shared contract as a prerequisite, not each other; put checks needing both results in a joining task.

1. Establish shared contracts and the minimum scaffolding needed to exercise the stage.
2. Plan real business logic and validation in small runnable pieces. Give each piece executable scenarios with explicit inputs and outcomes. Replace only dependencies with mocks, stubs or in-memory implementations.
3. Make verification of **all agreed business scenarios, input classes and boundaries in this stage** a prerequisite for connecting real integrations. This milestone must be achievable without a real database, broker or external service.
4. Reuse or connect real adapters and verify their actual guarantees, including concurrency, delivery or recovery where relevant. Check representative complete flows and any required deployed behavior.

For purely technical tasks, plan the actual technical outcome and checks at the affected boundaries. Skip inapplicable business milestones. Keep small plans brief.

## Completion and handoff

Check [review scope](../../rules/review-scope.md) for the plan. Complete any required [independent review](../../rules/review.md) of the agreement, design and task dependencies. Schedule future implementation reviews separately.

Finish when the requested depth is covered, each agreed outcome has an implementation and verification path, and the receiving agent can identify prerequisites, owners and the next action. For substantial agreements, link maintained sources and record their revisions. Link the agreement, refinements and separate open questions where they exist. Report actual approvals and review results, and the first runnable result with its expected evidence when applicable.

An initiative may be ready for refinement. Mark work ready for implementation only with the necessary decisions, acceptance, approvals and reviews settled. If blocked, identify the missing decision, source or check and what can proceed independently. Stop at handoff.
