# Review

Use these rules to decide when requirements, plans, designs, code, or maintained documents need independent review. Review against the [collaboration agreement](collaboration.md), the agreed outcome, project constraints, and applicable standards.

## Scope and timing

Obtain independent review when the user or project explicitly requires it or any condition below applies.

- The work changes a public contract or migrates existing data.
- Plausible interpretations of a business requirement lead to materially different outcomes. Ask the user to resolve the choice when authoritative sources leave it open. The reviewer checks that the artifact reflects the decision.
- Incorrect behavior or a design or integration decision could materially affect users, security, or recovery. Examples include changing an architectural boundary, an access policy, or how retries prevent duplicate external effects.
- A plan assigns dependent work to multiple implementers. Review the shared contracts, ordering, and ownership of the integrated result before handing off their tasks.

Assess each artifact separately. When independent review applies, review requirements and designs before dependent implementation, code after its checks run and before handoff, and maintained documents before others rely on their decisions or instructions.

When none of the conditions applies, self-checks that demonstrate the agreed result are sufficient for low-risk, reversible local changes. Verify an internal rename with the build and affected tests. Verify a corrected documentation command by running it and checking its output when authorized. When required checks fail or are unavailable, reassess the risk, report the gap, and keep the verification criterion open.

## One reviewer, applicable criteria

Use one independent reviewer for all applicable criteria by default. Add specialists only when explicitly requested by the user or specified by the selected procedure's explicit configuration.

| Criteria | What to verify |
| --- | --- |
| [Requirements](requirements.md) | Trace agreed behavior and acceptance criteria to their authoritative sources. |
| [Architecture](architecture.md) | Trace a call from its trigger through decisions to external effects. Check actual dependencies and the evidence for the boundaries used. |
| [Clean code](clean-code.md) | Inspect clarity, responsibilities, state and abstractions. |
| [Testing](testing.md) | Check which scenarios and failure paths the tests exercise through the affected boundaries. |
| [Engineering](engineering.md) | Check how the affected integrations handle resources, failures and operational data. |
| [Documentation](documentation.md) | Verify that descriptions, rationale and commands match the maintained system. |

For selected specialists, assign distinct responsibilities and consolidate overlapping findings.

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
