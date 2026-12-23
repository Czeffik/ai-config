# Define-task requirements

Status: approved for implementation on 2026-11-01 in the skill-design conversation. These requirements record the user's choices; later decisions are identified below. See the [define-task skill](../skills/define-task/SKILL.md) for operating details.

## Purpose and scope

Create a concrete, reusable skill that guides a person from supplied material or an initiative through agreement on business requirements, architecture, technical choices, and implementation tasks. The board-game backend discussed during discovery is an example, not the skill's domain or technology constraint.

The skill defines tasks and supporting planning documents. It does not implement application code, execute a PoC, or orchestrate implementation workers. Future experiments and verification are tasks, not work performed by this skill.

## Guided discovery

- Inspect available project context and authoritative material before asking for information. Reuse existing applicable agreements and explicit constraints.
- Work on one topic at a time with small groups of related questions. Ask a single question when its answer determines subsequent questions.
- Explain relevant options and consequences, and recommend an option when supported. Use concrete scenarios to clarify business rules, exceptions, and acceptance.
- Agree on consequential architecture and technical decisions, including relevant workload, availability, data ownership, communication, and failure behavior. Do not invent numerical targets or apply a fixed exhaustive questionnaire.
- Follow the approval, evidence, readiness, and separate-proposal requirements in the shared rules. A later invocation refines existing agreements instead of restarting discovery.

## Planning depth

- An initiative spanning systems is initially planned at service level: responsibilities, outcomes, contracts, dependencies, stages, and verification. Do not descend into class design.
- A concrete service change is planned through behavior, flows, component responsibilities, ports, data and effect contracts, and tests.
- Define key types or interfaces only when coordination requires them. Routine class and method design belongs to the implementing agent.
- Make the planned depth and any required further refinement explicit. Resolve questions affecting the correctness and acceptance of the current implementation stage before declaring it ready.

## Business-first task order

For each agreed stage, plan all its business logic in small runnable pieces with mocks, stubs, or in-memory implementations at dependency boundaries. Exercise actual business behavior as early as possible without a real database or other external integration.

Verify all agreed business scenarios, relevant input classes, and boundaries of that stage before connecting its real integrations. Then verify real adapters and complete flows under the testing rules. This sequence applies to the agreed stage, not necessarily the entire initiative. Doubles do not prove integration guarantees or substitute for the logic being verified.

Apply the repository's existing architecture and testing rules to purely technical tasks without inventing business behavior merely to fill a structure.

## Task definitions and handoff

Each task needs an observable goal, authoritative requirements, scope, dependencies and contracts, acceptance criteria, verification, and required review/completion evidence. Identify opportunities for independent work, conflicting shared changes, contract ownership, and responsibility for integration.

For a substantial task, keep a self-contained agreement with source revisions and linked refinements outside Git by default, with one primary home per fact and separate open questions and proposals. A small answer may fit in chat. Use a tracked document when the user or target project requires one; the delivery runner currently requires a staged plan. Another agent must be able to use a task and its references without the original conversation. Distinguish approval and definition readiness from execution progress and completed verification. This storage requirement reflects the later shared rule; the original approval provenance above remains historical.

## Original implementation verification

The original approval called for independent specification review before implementation, structural and reference validation, forward tests of a multi-service initiative and a concrete single-service change, and independent assessment of guidance and task usability. Material findings were to be resolved and verification limits disclosed. These are historical verification intentions, not evidence that checks were completed.

## Sources

The user explicitly selected: task definition only; business-first validation; all business behavior of the agreed stage before real integrations; small groups of related questions; and behavior/component/contract planning without routine class design. The user approved the implementation and verification plan before file edits.

Shared standards: [collaboration](../rules/collaboration.md), [requirements](../rules/requirements.md), [architecture](../rules/architecture.md), [clean code](../rules/clean-code.md), [engineering](../rules/engineering.md), [testing](../rules/testing.md), [review](../rules/review.md), and [documentation](../rules/documentation.md).
