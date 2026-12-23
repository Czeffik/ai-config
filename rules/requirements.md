# Requirements

When defining or changing requirements, acceptance criteria or plans, enforce evidence, agreement and readiness in both [working modes](collaboration.md). Project conventions may override presentation preferences.

## Intent and constraints

- Explicit technology or approach choices are binding. “Implement Redis caching” selects Redis. “Evaluate Redis for caching” requests an assessment. Reopen explicit choices only on evidence of a concrete problem or conflict. Consult me before changing direction.
- Separate outcomes and behavior from technical constraints and implementation. Resolve outstanding business questions separately.
- Check relevant project constraints such as volume, traffic, environment, performance, access and compatibility. Investigate gaps affecting correctness, scope, architecture or acceptance. Avoid invented targets, hypothetical scale and fixed checklists.

## Clear, verifiable descriptions

- Prefer plain descriptions and lists over new IDs. Refer to behavior by description or section in verification and review. Preserve relevant source references.
- State observable behavior, conditions, boundaries, limits, failures and checkable acceptance criteria. Leave test implementation open. Given/When/Then is optional for criteria.
- Use examples to clarify calculations, boundaries, transitions, failures or alternative interpretations. Explain outcomes and consequences. Label unagreed examples as proposals for my decision. Neither examples nor existing behavior establish approval.

## Shared requirements

- Keep working plans, task cards, proposals and run history outside version control unless the user or target project requires a tracked document.
- For substantial tasks, keep the agreement current and usable without chat history. Record outcome, scope, behavior, constraints, acceptance criteria, sources, accepted risks and deferred scope in the agreement.
- Update the agreement with approved changes. Keep recorded questions and unapproved proposals in a separate file. Recording a proposal grants no approval.
- Project approval applies locally. To change a shared standard, submit a separate unapproved proposal covering the problem, applicability, cross-project effects and gaps in current rules. Obtain explicit approval.

## Readiness for implementation

- Resolve the stage's behavior, correctness, scope, constraints and acceptance by the end of planning, before implementation. Leave routine choices within the plan to implementers.
- An accepted risk requires decided behavior and my explicit acceptance of residual uncertainty. Record consequences and agreed responses or limits.
- Defer only decisions unnecessary for this stage's correctness and acceptance. Define future scope and agree now on constraints it imposes today.
- If implementation exposes a gap, reopen the affected decision under the collaboration agreement. Avoid guesses and silent scope changes.
