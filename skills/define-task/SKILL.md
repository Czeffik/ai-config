---
name: define-task
description: Guide a user from source material or an initiative through agreed business behavior, architecture, and technical decisions to implementation tasks. Use to define a new task plan or refine an agreed initiative for selected services. Produces planning documents and task definitions; does not implement the tasks or run a proof of concept.
---

# Define tasks for implementation

Use this procedure when task definition or refinement is the requested output. Produce a plan another agent can use without the original conversation. Guide the user through the decisions needed for the requested planning level; reuse existing agreements and inspect available evidence before asking questions.

Read [collaboration](../../rules/collaboration.md) and [requirements](../../rules/requirements.md). Resolve all relative references against this skill's real directory, following symlinks. This skill works directly from the shared rules; it does not depend on other task skills being implemented.

## Execution boundary

This workflow permits investigation, planning documents, and independent review of those documents. Define future implementation, experiments, verification, and implementation reviews as tasks. Do not implement application code, run a PoC, provision infrastructure, start implementation agents, or report planned verification as completed. Approval of the plan does not itself request execution.

## How to lead the conversation

- Work through one topic at a time with a small group of related questions. Ask one question when its answer determines subsequent questions.
- For each unresolved decision, explain the concrete situation, possible outcomes, and consequences. Recommend an option when the evidence supports it. Use examples to expose competing interpretations; label proposed behavior as a proposal.
- Ask only for information not established by applicable authoritative sources. Distinguish an explicit technology constraint from an option to evaluate. Observed code and tests describe existing behavior but do not approve new business rules.
- Summarize decisions as they are made and update their primary document. Keep unapproved proposals and open questions separate from agreed requirements. Preserve existing approvals; reopen only the affected decision when new evidence warrants it.
- Follow the collaboration agreement for approvals. Ask for a business decision when it changes the plan. Keep a small, clear task's definition brief.

## 1. Establish context, scope, and planning depth

**Inspect:** project instructions, supplied business material, approved requirements and designs, and relevant service/code boundaries. Identify which sources are authoritative, conflicting, or missing. If a source cannot be accessed, disclose the gap and request the needed information instead of inventing its contents.

**Agree:** the intended outcome, included and excluded behavior, fixed constraints, affected systems, and the stage being defined. For a large initiative, distinguish the wider roadmap from the current stage. Ask about stage boundaries when they change dependencies or the business-first sequence.

Choose the planning depth from the request:

| Scope | Required depth |
| --- | --- |
| Initiative spanning services or systems | Service responsibilities, observable outcomes, shared contracts, dependencies, stages, and cross-service verification. Do not design classes. |
| A concrete change in selected services | Business flows, component responsibilities, ports, data and effect contracts, affected adapters, and verification. Specify key types or interfaces only when needed to coordinate work; leave routine classes and methods to implementers. |
| Refinement of an existing plan | Read the parent requirements, architecture, contracts, and tasks. Expand only the selected scope, link back to the parent plan, and preserve unaffected decisions and dependencies. |

**Output:** a concise scope agreement with sources, constraints, planning depth, stage boundary, and unresolved consequential questions.

**Proceed when:** planning is authorized and the necessary scope decisions are established. Continue independent investigation while a decision is pending.

## 2. Agree on business behavior

**Inspect:** the relevant source sections and existing contracts for the agreed scope. Describe behavior independently from its technical implementation.

**Resolve the applicable questions:**

| Topic | Decisions to make concrete |
| --- | --- |
| Purpose and current need | What problem does each capability solve, for whom, and why is it needed now? Reuse the maintained explanation and resolve material gaps from authoritative sources. |
| Operations and actors | Who can initiate each operation, with what input, and what observable result is required? |
| Rules and state | What makes the operation valid; which transitions and effects are allowed or prohibited? |
| Alternative outcomes | What happens at boundaries, on rejection, on repeated requests, or when necessary information is unavailable? |
| Timing and information | Which business deadlines, freshness limits, visibility rules, or ordering constraints affect correctness? |

Use this table to find relevant gaps, not as a mandatory questionnaire. Walk through concrete successful, rejected, and boundary scenarios where they clarify a decision. Do not derive a rule from an illustrative example without agreement.

**Output:** current agreed business requirements, verifiable acceptance criteria, source references, and a separate record of unresolved questions or proposals. Read [documentation](../../rules/documentation.md) before writing maintained documents.

**Proceed when:** behavior needed to choose the current solution is agreed. A technical investigation may inform a remaining decision, but do not mark the affected implementation stage ready while its correctness or acceptance remains undecided. Do not invent business behavior for a purely technical task; state its actual technical outcome and assess it at the relevant boundary.

## 3. Agree on architecture and technical decisions

Read [architecture](../../rules/architecture.md) at the agreed depth. Include [system architecture](../../rules/system-architecture.md) for service boundaries, data ownership, delivery, recovery or cloud decisions and [engineering](../../rules/engineering.md) for affected mechanisms. Consult [clean code](../../rules/clean-code.md) when defining internal responsibilities or state contracts.

**Inspect:** existing architecture and integrations, deployment constraints, operational evidence, and the approved behavior. Respect explicit technology choices and project requirements.

**Resolve what changes the design or task dependencies:**

- Responsibility and data ownership across the affected services; entry points, domain contracts, adapters, and allowed dependency direction.
- Observable contracts between tasks or services: necessary inputs, outcomes, failures, effects, and compatibility expectations.
- Relevant workload: traffic shape, concurrency, data volume, or growth. Obtain evidence or a user decision where a value affects the design; do not invent targets.
- Relevant availability, latency, consistency, transaction, duplicate-handling, retry, recovery, and data-loss requirements. Make success and failure meanings explicit before selecting mechanisms.
- Required technologies, deployment constraints, integrations, resource lifetimes, and operational visibility. Verify current technical facts when they determine a choice. Maintain the interface and infrastructure rationale required by the documentation rules, including actual consumers, access-control reasons, and accepted tradeoffs.

For a consequential choice, explain viable options, the recommendation, and its costs. Record the agreed decision with its source requirements. Use [architecture diagrams](../../rules/architecture-diagrams.md) at the planned abstraction level. An initiative-level plan is not a completed low-level design; identify views or details that need service-level refinement without deferring decisions that constrain current work.

**Output:** the architecture and technical decisions needed for the requested task depth, shared contracts, and explicit limits of any deferred design.

**Proceed when:** the current stage's correctness and acceptance are decided and its task boundaries can be stated. If resolving a question requires an experiment, define the experiment, expected evidence, and dependent blocked tasks; do not run it or invent its result.

## 4. Define tasks in business-first order

Read [testing](../../rules/testing.md) and its linked rules for the affected boundaries. Use the [task-plan format](references/task-plan.md).

For each agreed stage, define these dependencies:

1. Establish only the contracts and minimal project/test scaffolding needed to run the business logic.
2. Implement the stage's business behavior in small runnable pieces, using mocks, stubs, or in-memory implementations at dependency boundaries. Exercise real business logic, with explicit inputs and observable outcomes; do not mock the rules being verified. No real database, broker, or external service is required to validate this stage's business behavior.
3. Verify all agreed business scenarios, relevant input classes, and boundaries for that stage with those doubles. Give each business task executable acceptance scenarios so feedback starts before the entire stage is finished.
4. Connect the real integrations after that business verification milestone. Plan integration tests through real adapters and appropriate protocol servers, containers, or emulators under the testing rules. Doubles are not evidence that persistence, concurrency, delivery, or recovery guarantees work in the actual integration.
5. Verify representative complete flows through the actual interfaces, domain, and infrastructure, with targeted deployed checks when relevant.

The milestone covers the agreed stage. Inspect and reuse existing integrations where applicable. For a technical change, identify the trigger, the script's decision logic, and its external operations where present. Define verification for the affected behavior and boundaries at their actual scale.

Make each task a coherent, observable result. At initiative level retain service-level boundaries; at service level name the needed components and contracts. Link to shared requirements instead of copying them into every task. Split work when independent outcomes or owners warrant it, not into an automatic task per class.

For a task claimed independently executable, make its acceptance checkable once its declared prerequisites are met. Put scenarios spanning parallel tasks in a joining task or business milestone after both results, or declare the additional dependency. Do not hide a dependency in another task's acceptance criteria.

Assign [architecture checks](../../rules/testing.md#architecture-tests) to the tasks that create or change the relevant boundaries. Identify the dependency each check covers and how to verify it. For automated module checks, specify how they run locally and in CI.

State prerequisites, shared contract ownership, conflicting work areas, tasks that can proceed independently, and the task responsible for integrating their results. Resolve shared contracts before scheduling consumers in parallel. Task decomposition describes future work; it does not authorize launching workers.

**Output:** the task plan and cards at the requested depth, business verification milestones, dependencies, integration responsibility, verification, and required review responsibilities. A proposed task or service-level outline must not be presented as approved and ready to implement.

## 5. Review and hand off

Check [review scope](../../rules/review-scope.md) for the plan. When independent review applies, follow the [review rules](../../rules/review.md) and provide the business agreement, proposed design, task dependencies and evidence. The review covers the planning artifacts.

Check that every agreed behavior in the stage has an implementation and verification path; every task has sufficient context for its next action; dependencies respect the business-first milestone; and parallel work has stable contracts and integration responsibility. Define the later implementation reviews required by the review rules in the tasks, separately from reviews performed on this plan.

Evaluate findings, correct material issues within the agreement, and obtain targeted re-review. Return changed business or consequential design decisions to the user. Disclose unavailable required review or verification and keep the corresponding readiness criterion unmet.

Hand off the plan with its actual approval status. Include the following details.

- Where the agreed requirements, architecture, plan, and separate open questions are maintained.
- What is ready for implementation, what needs service-level refinement, and what is blocked on a decision or predecessor.
- Which planning reviews actually occurred, their disposition, and remaining limitations.
- The first runnable business result the implementation tasks are intended to deliver and the evidence expected from it.

Completion means a definition at the requested depth with required reviews, applicable approvals, and decisions affecting its correctness settled. An initiative outline can be ready for refinement while its service tasks still need detail. The skill ends at handoff.
