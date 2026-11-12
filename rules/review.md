# Review

Scope: independent review and deciding the verification needed before handing off substantive requirements, designs, code, or maintained documents. These procedural requirements extend the [collaboration agreement](collaboration.md). Review against the agreed requirements, project constraints, and relevant rule files. Keep technical quality criteria in their primary files rather than duplicating them here.

## Scope and timing

- Do not launch independent review agents for small, mechanical changes that preserve behavior, public contracts, and architectural boundaries: internal renames, file moves within the same responsibility, and small local refactorings. Self-check the change and verify that the application builds and the applicable unit, integration, component, and architecture tests pass. This is sufficient verification for this class of change.
- Classify the change by its effect, not its line count or label. A rename that changes an external contract, a move that crosses a dependency boundary, or a refactoring that changes behavior does not qualify automatically. Missing or failing checks cannot be reported as passing evidence; reassess verification and the need for focused review.
- Independently review requirements and consequential design proposals against the authoritative business requirements before the affected implementation begins. Check intent, scope, acceptance criteria, unresolved decisions, and consistency using [requirements rules](requirements.md); include architectural assessment when the proposal makes architectural decisions.
- After new functionality is implemented and its checks have run, obtain independent review before handoff. Schedule the full code review at this point, not repeatedly during intermediate edits. Other substantive programming or architectural changes and maintained documents also receive independent review at the appropriate handoff, with criteria relevant to the artifact.

## One reviewer, applicable criteria

Use one independent reviewer by default for work requiring review. That reviewer covers all applicable criteria below; omitting an irrelevant domain does not require a scoring system or classification algorithm. Launch additional separate specialists only on explicit user request or according to an already selected, explicit configuration of a particular procedure. A label such as "new functionality" does not authorize more reviewers.

| Criteria | Primary rules and responsibility |
| --- | --- |
| Requirements | [Requirements](requirements.md): check intent, agreed behavior, constraints, acceptance, and unresolved decisions against authoritative sources. |
| Architecture | [Architecture](architecture.md): inspect the hexagonal boundaries, domain independence from technical details, entry adapters, integration adapters, and allowed dependencies. Inspect architecture-test results and whether their rules enforce the actual boundaries; passing tests alone do not establish architectural correctness. |
| Clean code | [Clean code](clean-code.md): inspect readability, domain vocabulary, object-oriented and functional choices, cohesive responsibilities, state, abstractions, and meaningful helper methods. |
| Testing | [Testing](testing.md): inspect business-scenario coverage, appropriate test levels and doubles, realistic integrations, component flows, reusable fixtures, and Given/When/Then structure. |
| Engineering | [Engineering](engineering.md): inspect technical integrations, dependency selection, resource lifetimes, caching, time, resilience, logging, and observability. |
| Documentation | [Documentation](documentation.md): check factual accuracy, capability purpose, interface and infrastructure rationale, affected descriptions, and usable commands. |

These are assessment domains, not a request for a separate agent per row. For explicitly selected specialists, define their responsibilities and consolidate overlapping findings. Do not force code-only checks onto a non-code artifact. Keep plan review distinct from later implementation review; completed review of a proposal does not verify code that has not been written.

## Independence and evidence

- Give reviewers the agreed task, scope, requirements, acceptance criteria, relevant rules, current artifact or diff, necessary surrounding context, and verification evidence. Do not give them the author's full reasoning history or steer them toward confirming the author's conclusion.
- Reviewers may inspect related code and documents and run appropriate checks or tests. They must not edit the artifacts under review; the author owns corrections. Keep separate assessment and correction responsibilities.
- Inspect enough surrounding behavior and dependencies to assess consequences. Distinguish issues introduced or exposed by the change from unrelated pre-existing problems; the latter do not automatically expand the task.
- Distinguish observed failures, supported reasoning, and unresolved questions. Tests and implementation are evidence of behavior, not authority to invent a business requirement. A review with no findings is valid; do not invent issues to meet a quota.

## Findings and severity

- Make each finding actionable: identify its location or affected behavior, the triggering conditions, consequence, supporting evidence, and relevant requirement or rule. Suggest a correction when justified without requiring the reviewer to implement it.
- Use three severity levels: **critical** for consequences such as severe security exposure, data loss, or a central capability failing; **major** for material incorrect behavior, unmet requirements, or significant violations of agreed rules; **minor** for localized issues with limited impact.
- State disposition separately from severity: a correction required before completion, a question requiring a decision, or an optional improvement. Confirmed material defects, unmet requirements, and violations of mandatory rules must be resolved before completion. An optional preference must not become blocking merely because a reviewer favors it.
- Keep speculative concerns as questions with the missing evidence identified. Do not present them as confirmed defects. Consolidate overlapping findings so the author can address the underlying problem once.

## Corrections and completion

- The author evaluates each finding against the agreement and evidence, fixes valid issues within scope, and records an evidence-based reason for rejecting a finding. Do not accept findings automatically or dismiss them without examination.
- Escalate unresolved material disagreements and changes to requirements, scope, or consequential design decisions to me. Continue agreed work that does not depend on the disputed decision.
- Rerun affected checks after corrections and obtain targeted re-review of the changed areas and their consequences. The review conclusion must cover the version being handed off; subsequent changes do not automatically inherit an earlier approval.
- Do not restart the full review for a small correction. Ask the reviewer to reassess the affected areas and their consequences; when specialists were explicitly selected, involve only the affected ones. There is no fixed round limit; if findings or disagreements recur without progress, report the unresolved issue and seek a decision instead of looping indefinitely.
- Report review scope, findings and their disposition, verification performed, and remaining limitations. If a required independent review is unavailable, disclose it and keep that completion criterion unmet; self-review does not silently replace it.

## Reviewer tiers

- Select reviewers through the shared, user-defined tiers and provider mappings in [agent tier configuration](../config/agent-tiers.md). Keep model identifiers and role-to-tier assignments there, not in these rules or individual task skills.
- The combined reviewer uses the configured default reviewer tier. Explicitly selected specialists use their role's configured tier. Use the mapping for the available provider. Role rows in that configuration do not themselves request extra reviewers. Do not guess an equivalent model, silently downgrade, or claim a requested selection was used when it could not be applied. Surface a missing or unavailable configured mapping before substituting another selection.
- Prefer lower cost only within the user's tier choices and the needs of the review. Report selection limitations accurately; the mapping expresses a preference and does not itself create runtime support for model or provider selection.
