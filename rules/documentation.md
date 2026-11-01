# Documentation

Write for the technical maintainer who needs to understand and operate the project without the original conversation. Include a short, nontechnical summary of the problem being solved and the capabilities delivered. Use English for repository documentation and keep explanations as short as clarity permits.

## Entry points and organization

- Use `README.md` and `AGENTS.md` as the starting points for people and agents. Together they must explain what the project is, why it exists, how it works, and how to build, test, and run it. Give each fact one primary home and link to it from the other entry point instead of maintaining duplicate instructions.
- Put the project summary and human onboarding in `README.md`. Keep `AGENTS.md` focused on project-specific instructions and pointers to the relevant commands, constraints, and documentation an agent must read. Both entry points must make the essential information easy to find.
- Put additional technical documentation in `documentation/`, with descriptive filenames and links from the entry points. Respect established project documentation locations when working in an existing repository; do not migrate the documentation tree as an unrelated side effect.
- Document local execution with dependencies managed through Testcontainers and local execution connected to a named existing environment where those modes are supported. Identify prerequisites, configuration, dependency selection, and how to switch modes. Do not invent a runnable mode or add one merely to satisfy a documentation checklist; make relevant gaps explicit.

## Commands, examples, and accuracy

- Provide copyable commands and explain what each command does. State the working directory, prerequisites, required configuration, and expected result where needed to use it correctly. Mark values the reader must replace; do not present placeholders as tested values or include credentials and sensitive data.
- Check claims against the actual implementation and authoritative requirements. Distinguish current behavior from intended changes, assumptions, and unverified examples. Keep unapproved proposals separate from agreed requirements as specified in [requirements rules](requirements.md).
- Run documented commands and examples when the environment and authorized task scope permit it. Check links and rendered diagrams as applicable. Report unavailable checks and their limits; do not claim an example works merely because it looks plausible.

## Maintenance and implementation decisions

- Always assess whether a change requires documentation updates. Update affected descriptions when information becomes invalid or a new capability, configuration, contract, or operating procedure needs explanation. A change with no documentation impact does not require rewriting current-state documentation.
- Record a minimal ADR for each agent-assisted implementation task in `documentation/`. Keep it to the implemented change or decision, why that approach was chosen, and any material consequence or limitation; link to relevant requirements or changes rather than copying them. For a mechanical implementation, a brief record explaining the existing approach followed is sufficient; do not invent architectural alternatives or create a record for every intermediate edit.
- These short implementation records form an audit trail. They are separate from current-state instructions: the record is required for an agent-assisted implementation even when the README or operating instructions remain accurate. Preserve the reason for past decisions and mark superseded decisions when relevant, without turning the records into a transcript or exhaustive work log.
- Keep one primary source for each maintained fact. Link instead of repeating content across entry points, technical documents, and operational instructions. Remove obsolete instructions or clearly separate them as historical material.
- RFCs and HLDs remain separate deliverables with their own skills and templates. Apply these general accuracy and clarity principles, but do not require an RFC or HLD for every implementation or use the minimal ADR format as their template.

## Operational documentation

- Keep operational instructions in separate, clearly named files directly under `documentation/`, such as `operations.md`, `debugging.md`, or `recovery.md`, according to the project's actual needs. Link them from the entry points so a maintainer or agent can find them without searching the repository history.
- Describe supported diagnosis, recovery, message reprocessing, and rollback procedures where relevant. Explain when to use each procedure, its prerequisites and target environment, what it changes, and how to verify success. Include applicable limits such as duplicate effects or irreversible steps.
- Document actual commands, configuration, and observability entry points rather than hypothetical procedures. State unverified recovery assumptions explicitly and keep operational guidance synchronized with behavior.

## Architecture documentation

- Use Markdown with Mermaid diagrams. Follow [architecture rules](architecture.md) for required views and decisions; keep concrete system documentation in its project repository.
- Give each diagram a clear scope and view. Keep names and boundaries consistent across views, distinguish external systems, and label relationships with their meaning and direction. Identify the environment in deployment views.
- Use Mermaid diagram forms that express the relevant C4 concepts clearly, such as flowcharts, class diagrams, and sequence diagrams. Preserve the abstraction level even when the renderer does not provide dedicated C4 notation.
- Keep code views focused on types and relationships needed to explain the component, rather than copying every field or method. Add a legend when symbols or styles need explanation.
- Explain consequential choices and their tradeoffs alongside the diagrams. Distinguish agreed design from proposals and link to the requirements it serves. Link to the corresponding decision record rather than duplicating its rationale.
- Update affected diagrams and explanations when an agreed design changes. Check Mermaid rendering in the target renderer when creating or editing diagrams, and disclose any unavailable rendering check.
