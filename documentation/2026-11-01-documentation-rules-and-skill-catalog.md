# Documentation rules and skill catalog

Date: 2026-11-01. Status: agreed and implemented.

Policy update, 2026-11-12: the per-task implementation-record policy below is superseded by the current [documentation rules](../rules/documentation.md#maintenance-and-decision-records). Maintained capability and design context remains required; a separate ADR is proposed only when useful for a lasting decision. The original decision is preserved here as history.

- Decision: consolidate the empty OOP, functional-programming, and readability review placeholders into `review-clean-code`; add empty engineering and requirements review placeholders. Preserve separate RFC and HLD skills.
- Reason: the catalog should match the agreed reviewer responsibilities, with related implementation choices assessed together. Skill procedures remain deferred.
- Decision: extend [documentation rules](../rules/documentation.md) to cover maintainer onboarding, operational guidance, verified examples, and minimal implementation decision records.
- Reason: people and agents need discoverable project knowledge and concise explanations of decisions, with one primary source for each fact.
- Limit: installer simplification and validation on an existing project remain deferred; no global configuration was activated.
