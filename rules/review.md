# Review

Review each artifact against the [agreement](collaboration.md), intended outcome, project constraints and applicable standards.

## Scope and timing

Use [review scope and timing](review-scope.md) to decide when independent review applies.

<!-- runner:start one-reviewer-applicable-criteria -->
## One reviewer, applicable criteria

Default to one independent reviewer across applicable criteria. Add specialists only on explicit user request or explicit configuration in the selected procedure. Assign distinct responsibilities.

- [Requirements](requirements.md) — Trace behavior and acceptance to authoritative sources.
- [Architecture](architecture.md) — Trace trigger, decisions and external effects. Verify dependencies and evidence for boundaries. Check [system guarantees](system-architecture.md) when affected.
- [Clean code](clean-code.md) — Inspect clarity, responsibilities, state and abstractions.
- [Testing](testing.md) — Check scenarios and failures exercised through affected boundaries.
- [Engineering](engineering.md) — Check integration resources, failures and operational data.
- [Documentation](documentation.md) — Verify descriptions, rationale and commands against the maintained system.
<!-- runner:end one-reviewer-applicable-criteria -->
<!-- runner:require system-architecture.md -->

## Independence and evidence

- Provide the agreed task, scope, requirements, acceptance criteria, applicable rules, current artifact or diff, necessary context and verification evidence. Omit the author's full reasoning history and avoid steering conclusions.
- <!-- runner:start independence-and-evidence -->
  Reviewers may inspect related code and documents and run checks. Reviewers never edit the artifact. The author owns corrections.
- Trace consequences through dependencies. Separate introduced or exposed issues from unrelated existing ones. Existing issues alone do not expand scope.
- Distinguish observed failures, supported inferences and open questions. Tests and code alone cannot establish business requirements. Zero findings is valid.
<!-- runner:end independence-and-evidence -->

## Findings and severity

- Give location or behavior, trigger, consequence, evidence and governing requirement or rule. Recommend justified corrections. Merge duplicates. Frame speculation as questions identifying missing evidence.
- **Critical** covers severe security exposure, data loss or failure of a central capability. **Major** covers material errors, unmet requirements or significant rule violations. **Minor** covers localized, limited impact.
- Separately classify each as required correction, decision needed or optional improvement. Resolve confirmed material defects, unmet requirements and mandatory violations before completion. Preferences alone never block delivery.

## Corrections and completion

- <!-- runner:start corrections-and-completion -->
  The author checks each finding against evidence and agreement, fixes valid issues in scope and records evidence for rejections.<!-- runner:end corrections-and-completion -->
- Bring unresolved material disputes and changes to requirements, scope or consequential design to me. Continue unaffected agreed work.
- Rerun affected checks. Obtain targeted re-review of changes and consequences on the handoff version. For small fixes, skip full restarts. Involve only affected specialists. No fixed round limit applies. If progress stalls, report the issue and seek a decision.
- Report scope, findings, dispositions, checks and limitations. Disclose unavailable required independent review and leave it unmet. Self-review cannot substitute.

## Reviewer tiers

- Keep model IDs and role assignments in the [shared configuration](../config/agent-tiers.md). Resolve the default reviewer tier and any selected specialist's configured tier through the provider's mapping. Role entries alone never request specialists.
- Prefer lower cost within user choices and review needs. Report missing mappings or unsupported selections before any substitution. Never guess equivalents, silently downgrade or misreport the actual selection. Configuration alone cannot enable runtime support.
