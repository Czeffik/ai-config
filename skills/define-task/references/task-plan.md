# Task-plan format

Use this format when decomposing the agreed work or refining an existing plan. Match the project's documentation conventions. These are content requirements, not a demand for one new file per section or task.

## Maintained documents

Read the repository's documentation rules through the skill entry point. Use the existing documentation location, normally `documentation/` in a new project. Keep one primary source for each fact:

- **Agreed requirements:** the current purpose and need for each business capability, outcome, scope, behavior, constraints, acceptance criteria, and authoritative sources.
- **Architecture and decisions:** responsibilities, contracts, relevant design views, and the interface and infrastructure rationale required by the documentation rules. Reuse maintained context; a separate ADR is not required for each task.
- **Task plan:** current stage, task definitions, dependencies, readiness, verification milestones, and integration responsibility.
- **Open questions and proposals:** a separate file for unapproved behavior, decision options, and the work each unresolved decision blocks. Create it only when there is something to record.

Use descriptive titles and links to behavior or source sections rather than inventing requirement identifiers. Preserve existing source references. Record approvals and their scope only when the user or an applicable authoritative source establishes them. A filename or status label is not evidence of approval.

## Plan overview

State the requested planning depth and agreed stage boundary, linking to the primary requirements and design. Show how the stage contributes to the wider initiative when applicable.

Use an ordered list, dependency table, or diagram that makes the following visible:

- Which tasks establish shared contracts or necessary scaffolding.
- The small business implementation tasks, each runnable with dependency doubles.
- The milestone at which all agreed business scenarios of this stage have been verified before real integration work begins.
- Adapter integration tasks and complete-flow verification.
- Which tasks can run independently, what shared changes prevent parallel work, and who owns contract changes and integration of results.

For a change with no business behavior to implement, explain that applicability and show the actual technical verification path instead of manufacturing business work.

Do not confuse definition readiness with implementation progress. A task can need refinement, await a decision, or be defined and approved while still depending on unfinished implementation. Do not mark future tests, reviews, or predecessor tasks completed without evidence.

## Task card

Use a descriptive action title and fill the fields needed at the agreed depth. For a small task, concise bullets can cover all fields; omit only fields that are inapplicable and obvious from context.

| Field | Required information |
| --- | --- |
| Goal and observable result | What capability or verifiable outcome the task delivers and why it contributes to the agreed stage; link to the maintained explanation of the problem and current need. |
| Requirements and sources | Links to the precise agreed behavior, relevant examples, constraints, and source sections. Keep shared facts in their primary home. |
| Scope and boundaries | Affected services at initiative depth; affected flows, components, ports, or adapters at service depth. Name important exclusions that prevent likely scope expansion. |
| Prerequisites and contracts | Required predecessor results and agreed input, outcome, failure, and effect contracts. Identify who owns shared contracts and where their definitions live. |
| Acceptance criteria | Observable successful, rejected, boundary, and failure behavior relevant to this task. Use concrete values or examples when agreed and useful; do not invent business decisions to fill the card. |
| Verification | The appropriate test level, actual code under test, allowed dependency doubles or integration environment, applicable automated architecture checks, and evidence expected. Link known project commands; if a command does not yet exist, define the required check without pretending a command was tested. |
| Review and completion | Applicable independent reviewer responsibilities and timing under the review rules, required corrections, documentation changes, and the evidence the implementing agent must hand off. |
| Readiness and coordination | Required refinement or unresolved decisions, dependency readiness, permitted parallel work, shared work areas, and the task or role responsible for integration. |

Business tasks must state which real behavior is exercised and which dependencies are replaced. The expected result must include relevant state changes, outcome events, and allowed or prohibited effects under the agreed architecture. A fake dependency cannot stand in for the business rule being verified.

For each affected dependency boundary, name the check and its owner under the [architecture-test rules](../../../rules/testing.md#architecture-tests). Record the local and CI commands for automated module checks when known.

Every task's acceptance must be achievable from its declared prerequisites. Put cross-task scenarios after the contributing tasks in a joining task or milestone, or state their extra dependencies explicitly. Two tasks are not independently completable if either silently requires the other's implementation to pass its own acceptance criteria.

An experiment task must identify the unresolved question, bounded scope, scenarios or measurements, evidence needed for a decision, and which tasks await its result. Its acceptance is obtaining reliable evidence, not forcing a favorable outcome. Defining it does not authorize this skill to execute it.

## Refining an initiative task

Start from the parent task and the current approved sources. Preserve the parent outcome, service contracts, stage ordering, exclusions, and external dependencies. If refinement reveals a consequential gap, identify the affected work and return that decision to the user.

Add service-internal behavior, component responsibilities, ports, data contracts, test scenarios, and internal dependencies. Specify key types or interfaces only when other tasks need to rely on them. Do not require a class-and-method inventory.

Link the parent task to the refinement and the refined plan back to its sources. Update the parent's next action or readiness accurately; preserve unrelated tasks and execution evidence. Avoid maintaining two competing versions of the same requirements or task definition.

## Handoff check

A receiving agent should be able to identify what to do next, what not to change, which decisions already apply, what must be ready first, and how to demonstrate completion using the task card and its links. If a critical answer still requires reconstructing the author's conversation, add the missing agreement or reference before claiming the task is ready.
