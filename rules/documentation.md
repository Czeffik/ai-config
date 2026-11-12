# Documentation

These are required standards when creating or maintaining documentation, within the requested scope. Assess documentation impact for every change; that does not require a new document for every task. Explicitly stated defaults may yield to user or project requirements under the [collaboration agreement](collaboration.md).

Write for the technical maintainer who needs to understand and operate the project without the original conversation. Include a short, nontechnical project summary, and preserve the purpose and context of individual capabilities as described below. Use English by default, subject to the agreed artifact language; documents in ai-config itself are in English. Keep explanations as short as clarity permits.

## Entry points and organization

- Use `README.md` and `AGENTS.md` as the starting points for people and agents. Together they must explain what the project is, why it exists, how it works, and how to build, test, and run it. Give each fact one primary home and link to it from the other entry point instead of maintaining duplicate instructions.
- Put the project summary and human onboarding in `README.md`. Keep `AGENTS.md` focused on project-specific instructions and pointers to the relevant commands, constraints, and documentation an agent must read. Both entry points must make the essential information easy to find.
- Put additional technical documentation in `documentation/`, with descriptive filenames and links from the entry points. Respect established project documentation locations when working in an existing repository; do not migrate the documentation tree as an unrelated side effect.
- Document local execution with dependencies managed through Testcontainers and local execution connected to a named existing environment where those modes are supported. Identify prerequisites, configuration, dependency selection, and how to switch modes. Do not invent a runnable mode or add one merely to satisfy a documentation checklist; make relevant gaps explicit.

## Purpose and design context

- Maintain an explanation of every business capability: the problem it solves now, who needs it, and why it is needed. A list of endpoints or a description of code is insufficient. Keep this context with the existing capability or requirements documentation and update the affected explanation when the need or behavior changes.
- Explain the actual interface choices, their consumers, and the reasons for their authentication, authorization, and exposure boundaries. For example, a CLI may exist because only a GitLab pipeline invokes the capability; a REST interface should identify its actual consumers and why the chosen access controls fit them. These are examples to explain when true, not prescribed interfaces or security decisions.
- Explain infrastructure choices and their material tradeoffs in the maintained design context. For example, if files in Git were chosen to deliver sooner instead of introducing a database, state that reason and the accepted limitations. Do not infer the rationale from the technology alone or invent an approval for it.
- Reuse and update existing documentation, linking to the primary explanation rather than copying it into each task or decision record. Identify missing rationale as unknown and seek its source when needed for the change; do not reconstruct it as fact. A local change does not authorize an unrelated documentation rewrite.

## Commands, examples, and accuracy

- Provide copyable commands and explain what each command does. State the working directory, prerequisites, required configuration, and expected result where needed to use it correctly. Mark values the reader must replace; do not present placeholders as tested values or include credentials and sensitive data.
- Check claims against the actual implementation and authoritative requirements. Distinguish current behavior from intended changes, assumptions, and unverified examples. Keep unapproved proposals separate from agreed requirements as specified in [requirements rules](requirements.md).
- Run documented commands and examples when the environment and authorized task scope permit it. Check links and rendered diagrams as applicable. Report unavailable checks and their limits; do not claim an example works merely because it looks plausible.

## Maintenance and decision records

- Always assess whether a change requires documentation updates. Update affected descriptions when information becomes invalid or a new capability, configuration, contract, or operating procedure needs explanation. A change with no documentation impact does not require rewriting current-state documentation.
- Propose an ADR for a lasting architectural or technical decision whose rationale and consequences will matter to a future maintainer and are not clear from the code or existing documentation. A separate ADR is optional unless required by the project or task; reuse an existing decision document where appropriate. When selected, explain the problem, chosen approach, rationale, and material consequences, linking to the relevant requirements instead of copying them.
- Routine corrections, renames, and implementation of an already agreed pattern can be explained in the existing PR or change description. Neither an ADR nor a replacement diary or implementation record is required for every task. Keeping current capability and design context accurate is a separate responsibility from creating an ADR.
- Preserve historical ADRs and decision records. Mark superseded policy or decisions with a brief note and a link to the current source; do not rewrite past approvals or verification as though they applied to the new policy.
- Keep one primary source for each maintained fact. Link instead of repeating content across entry points, technical documents, and operational instructions. Remove obsolete instructions or clearly separate them as historical material.
- RFCs and HLDs remain separate deliverables. Apply these general accuracy and clarity principles, but do not require an RFC or HLD for every implementation or use an ADR as their template.

| Change | Documentation and ADR judgment |
| --- | --- |
| Change a timeout within an existing contract | Update the affected configuration or contract description. A routine adjustment does not need an ADR; propose one if it establishes a lasting failure or latency policy with non-obvious consequences. |
| Choose event-delivery guarantees | Maintain the agreed guarantees and recovery behavior. Propose an ADR when the enduring consistency, duplicate-handling, or delivery tradeoff needs its own rationale. |
| Change the database | Update the maintained design, operating instructions, and affected capability or contract context. Propose an ADR for the durable storage choice and its consequences when the existing documentation does not already explain them. |
| Mechanically move a file within the same responsibility | Repair affected paths and links. The existing change description is sufficient; no ADR is needed merely for the move. |

## Operational documentation

- Keep operational instructions in separate, clearly named files directly under `documentation/`, such as `operations.md`, `debugging.md`, or `recovery.md`, according to the project's actual needs. Link them from the entry points so a maintainer or agent can find them without searching the repository history.
- Describe supported diagnosis, recovery, message reprocessing, and rollback procedures where relevant. Explain when to use each procedure, its prerequisites and target environment, what it changes, and how to verify success. Include applicable limits such as duplicate effects or irreversible steps.
- Document actual commands, configuration, and observability entry points rather than hypothetical procedures. State unverified recovery assumptions explicitly and keep operational guidance synchronized with behavior.

## Architecture documentation

- Use Markdown with Mermaid diagrams. Follow [architecture rules](architecture.md) for required views and decisions; keep concrete system documentation in its project repository.
- Give each diagram a clear scope and view. Keep names and boundaries consistent across views, distinguish external systems, and label relationships with their meaning and direction. Identify the environment in deployment views.
- Use Mermaid diagram forms that express the relevant C4 concepts clearly, such as flowcharts, class diagrams, and sequence diagrams. Preserve the abstraction level even when the renderer does not provide dedicated C4 notation.
- Keep code views focused on types and relationships needed to explain the component, rather than copying every field or method. Add a legend when symbols or styles need explanation.
- Explain consequential choices and their tradeoffs alongside the diagrams. Distinguish agreed design from proposals and link to the requirements it serves. When a decision record exists, link to its rationale instead of duplicating it.
- Update affected diagrams and explanations when an agreed design changes. Check Mermaid rendering in the target renderer when creating or editing diagrams, and disclose any unavailable rendering check.
