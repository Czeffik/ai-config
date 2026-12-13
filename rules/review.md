# Review

Review each artifact against the [agreement](collaboration.md), intended outcome, project constraints and applicable standards.

## Scope and timing

Assess each artifact separately. Obtain independent review if the user or project explicitly requires it or any condition below applies.

- A public contract changes or existing data migrates.
- Plausible business interpretations materially change outcomes. Ask the user to settle choices left open by authoritative sources. Review against that decision.
- Incorrect behavior, design or integration decisions could materially affect users, security or recovery. Examples include boundary changes, access policies and retries risking duplicate effects.
- A plan assigns dependent tasks across implementers. Review shared contracts, order and integration ownership before handoff.

When required, review requirements and designs before dependent implementation, code after checks and before handoff, and maintained documents before others rely on them.

Otherwise, demonstrable self-checks suffice for low-risk, reversible local changes. Verify internal renames with the build and affected tests. Run corrected documentation commands when authorized and check output. If required checks fail or are unavailable, reassess risk, report gaps and leave verification open.

## One reviewer, applicable criteria

Default to one independent reviewer across applicable criteria. Add specialists only on explicit user request or explicit configuration in the selected procedure. Assign distinct responsibilities.

- [Requirements](requirements.md) — Trace behavior and acceptance to authoritative sources.
- [Architecture](architecture.md) — Trace trigger, decisions and external effects. Verify dependencies and evidence for boundaries. Check [system guarantees](system-architecture.md) when affected.
- [Clean code](clean-code.md) — Inspect clarity, responsibilities, state and abstractions.
- [Testing](testing.md) — Check scenarios and failures exercised through affected boundaries.
- [Engineering](engineering.md) — Check integration resources, failures and operational data.
- [Documentation](documentation.md) — Verify descriptions, rationale and commands against the maintained system.

## Independence and evidence

- Provide the agreed task, scope, requirements, acceptance criteria, applicable rules, current artifact or diff, necessary context and verification evidence. Omit the author's full reasoning history and avoid steering conclusions.
- Reviewers may inspect related code and documents and run checks. Reviewers never edit the artifact. The author owns corrections.
- Trace consequences through dependencies. Separate introduced or exposed issues from unrelated existing ones. Existing issues alone do not expand scope.
- Distinguish observed failures, supported inferences and open questions. Tests and code alone cannot establish business requirements. Zero findings is valid.

## Findings and severity

- Give location or behavior, trigger, consequence, evidence and governing requirement or rule. Recommend justified corrections. Merge duplicates. Frame speculation as questions identifying missing evidence.
- **Critical** covers severe security exposure, data loss or failure of a central capability. **Major** covers material errors, unmet requirements or significant rule violations. **Minor** covers localized, limited impact.
- Separately classify each as required correction, decision needed or optional improvement. Resolve confirmed material defects, unmet requirements and mandatory violations before completion. Preferences alone never block delivery.

## Corrections and completion

- The author checks each finding against evidence and agreement, fixes valid issues in scope and records evidence for rejections.
- Bring unresolved material disputes and changes to requirements, scope or consequential design to me. Continue unaffected agreed work.
- Rerun affected checks. Obtain targeted re-review of changes and consequences on the handoff version. For small fixes, skip full restarts. Involve only affected specialists. No fixed round limit applies. If progress stalls, report the issue and seek a decision.
- Report scope, findings, dispositions, checks and limitations. Disclose unavailable required independent review and leave it unmet. Self-review cannot substitute.

## Reviewer tiers

- Keep model IDs and role assignments in the [shared configuration](../config/agent-tiers.md). Resolve the default reviewer tier and any selected specialist's configured tier through the provider's mapping. Role entries alone never request specialists.
- Prefer lower cost within user choices and review needs. Report missing mappings or unsupported selections before any substitution. Never guess equivalents, silently downgrade or misreport the actual selection. Configuration alone cannot enable runtime support.
