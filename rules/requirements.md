# Requirements

Scope: defining or changing requirements, acceptance criteria, and plans. Evidence, agreed behavior, and readiness are mandatory standards under the [collaboration agreement](collaboration.md) in every working mode. Presentation preferences may follow explicit project conventions. Keep task-specific requirements in the relevant project's documentation.

## Intent and constraints

- Treat an explicit technology or approach choice as an agreed constraint. "Implement Redis caching" specifies a choice; "Evaluate Redis for caching" requests an assessment. Reopen an explicit choice only when evidence reveals a concrete problem or conflict, and consult me before changing direction.
- Describe the intended outcome and required behavior separately from technology constraints and implementation details. A selected technology does not answer unresolved business questions.
- Use applicable project context for constraints such as data volume, traffic, environment, performance, access, and compatibility. Investigate gaps that could change correctness, scope, architecture, or acceptance. Do not invent targets, impose hypothetical scale requirements, or require every task to complete a fixed checklist of categories.

## Clear, verifiable descriptions

- Prefer plain language and descriptive lists rather than introducing requirement identifiers. Refer to behavior by its description or section in verification and review; preserve relevant references to existing source material.
- State observable behavior, relevant conditions and limits, and acceptance criteria that can be checked. Cover relevant boundaries and failure behavior without prescribing the test implementation.
- Add concrete examples where they clarify calculations, boundaries, state transitions, failures, or competing interpretations. Explain the possible outcomes and their consequences so I understand the decision. Do not require Given / When / Then formatting for every criterion.
- Examples must reflect agreed behavior or be clearly presented as proposals for my decision. Neither an illustrative example nor observed implementation behavior establishes business approval on its own.

## Shared requirements

- For substantial tasks, maintain current agreed requirements in the project's documentation, preferably in a dedicated folder, following existing project conventions. Make the current agreement usable by another agent without the full conversation: include the agreed outcome, scope, behavior, constraints, acceptance criteria, and relevant sources.
- Keep the requirements synchronized with approved changes. Record relevant accepted risks and the boundaries of deferred work. Do not silently replace an agreement with a proposal.
- If recording open questions or unapproved proposals, keep them in a separate file rather than mixing them into the agreed requirements. A document's existence does not establish approval.

## Readiness for implementation

- By the end of planning, resolve questions that determine the correctness, scope, constraints, or acceptance of the current implementation stage. Do not start that stage with undecided requirements for the behavior it will deliver. Routine implementation choices can remain with the implementing agent within the approved plan.
- An accepted risk is a remaining uncertainty I explicitly accept after the required behavior has been decided. Describe its consequence and any agreed response or limit. Do not use "accepted risk" to conceal a missing business decision.
- Defer only decisions that are unnecessary for the current stage's correctness or acceptance, and make the future scope clear. If a later decision constrains today's implementation, agree on that constraint now.
- If implementation reveals a new requirement gap, reopen the affected decision under the collaboration agreement rather than guessing or silently extending scope. Readiness does not guarantee that no new information will emerge.
