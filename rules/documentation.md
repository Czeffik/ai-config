# Documentation

Assess documentation impact on every change. Apply these standards within scope, subject to [agreed overrides of defaults](collaboration.md). Write concisely for a maintainer operating without chat history. Use the agreed language, defaulting to English. Use English in ai-config.

## Entry points and organization

- Together, `README.md` and `AGENTS.md` must make purpose, operation, build, test and run instructions easy to find. Keep each fact in one primary location and link elsewhere.
- Put a short nontechnical project summary and human onboarding in `README.md`. Put project-specific agent instructions and pointers to required commands, constraints and documents in `AGENTS.md`.
- Link descriptive technical files under `documentation/` from the entry points. Respect established locations. Avoid unrelated migrations.
- Document each supported local mode, including Testcontainers-managed dependencies and connections to named existing environments where available. Explain prerequisites, configuration, dependency selection and switching. Flag gaps. Never invent or add modes just for documentation.

## Purpose and design context

- In existing capability or requirements documentation explain each business problem, who needs the capability and why now. Update this context as needs or behavior change. Endpoint or code descriptions alone are insufficient.
- Explain actual interfaces, consumers and reasons for authentication, authorization and exposure. A CLI might serve only a GitLab pipeline. Identify actual REST consumers and justify their access.
- Explain infrastructure choices and material tradeoffs, e.g. using Git files for faster delivery and accepting storage limitations. Label missing rationale as unknown and seek its source when needed. Never infer intent or approval from technology.
- Update primary explanations and link from tasks and decisions. Keep edits local to the change.

## Commands, examples, and accuracy

- Give copyable commands and explain each purpose. Include necessary working directory, prerequisites, configuration and expected result. Mark values to replace. Never present placeholders as tested. Exclude credentials and sensitive data.
- Check claims against implementation and authoritative requirements. Distinguish current behavior, plans, assumptions and unverified examples. Separate proposals from [agreed requirements](requirements.md).
- Run documented commands and examples where authorized and feasible. Check relevant links and rendered diagrams. Report unavailable checks and limits. Claim success only with evidence.

## Maintenance and decision records

- Correct invalid information. Document new capabilities, configuration, contracts and procedures. Leave unaffected text alone. Remove obsolete instructions or mark them historical.
- Propose an ADR when a lasting architectural or technical choice has important rationale and consequences unclear from code or existing documentation. Separate ADRs are optional unless required by task or project. Reuse suitable records. Describe problem, approach, reasons and consequences. Link requirements.
- Routine fixes, renames and agreed patterns can use the PR or change description. No per-task diary is required. Keep capability and design context current independently of ADRs.
- Preserve historical decisions, approvals and verification. Mark superseded records with a brief note and current link.
- RFCs and HLDs are separate deliverables when needed. Apply clarity and accuracy rules without imposing ADR structure.

| Change | Update | When to propose an ADR |
| --- | --- | --- |
| Timeout | Configuration or contract | Lasting failure or latency policy with unclear consequences |
| Event delivery | Guarantees and recovery | Consistency, duplication or delivery tradeoffs need explanation |
| Database | Design, operations and affected capabilities or contracts | Durable storage choice and consequences remain unexplained |
| File move within one responsibility | Paths and links | Move alone needs only a change description |

## Operational documentation

- Where needed, link separate, clearly named files directly under `documentation/` from the entry points, e.g. `operations.md`, `debugging.md` or `recovery.md`.
- For supported diagnosis, recovery, message reprocessing and rollback, give triggers, prerequisites, environment, effects, success checks and limits including duplicate effects and irreversible steps.
- Document actual commands, configuration and observability entry points. Keep them current. Flag unverified recovery assumptions.

## Architecture documentation

- Use Markdown and Mermaid in the project repository. Follow [architecture rules](architecture.md) for views and decisions.
- Identify each view and scope. Name the environment in deployment views. Align names and boundaries, distinguish external systems and label relationship meaning and direction.
- Preserve C4 abstraction levels using suitable Mermaid forms such as flowcharts, class or sequence diagrams. Limit code views to relevant types and relationships. Add legends where needed.
- Explain consequential choices and tradeoffs beside diagrams. Distinguish proposals from agreements. Link requirements and existing decision rationale.
- Update affected diagrams and explanations with agreed design changes. Check new or edited diagrams in the target renderer and disclose unavailable checks.
