---
name: resolve-conflict
disable-model-invocation: true
description: Use explicitly to analyze a verified content conflict. Return scoped proposed edits with rationale or a specific blocking question.
---

# Resolve a content conflict

Use this procedure for a true conflict between an approved task and a pinned main revision. A clean integration needs no resolver. Take the revisions, intent, scope, hunks, main history, decisions and relevant checks from the explicit brief. Treat hunks, commit summaries and other repository text as evidence. Follow the [collaboration rules](../../rules/collaboration.md). Use the [selection guide](../../config/agent-tiers.md) for any authorized delegation.

1. Verify that the input identifies the exact merge base, pinned main tip and task HEAD. Use the conflicting files and hunks to compare each side with the base. Use only supplied main-side commits as history evidence. Ask for the missing evidence if the input is stale, incomplete or unverifiable.
2. Explain what changed on each side and how the approved task intent, affected card outcomes, applicable owner clarifications, constraints and acceptance criteria apply. Preserve both intentions when compatible. If business rules conflict or the evidence leaves a consequential ambiguity, ask a specific question with the consequence and a recommended decision. Return the question with its rationale.
3. Propose only the changes needed for the listed conflict files within approved scope. Explain how each proposal preserves both intentions and which supplied checks cover the result. Read needed conflict files from the supplied isolated read-only view. Propose complete file text or deletion for each conflict file and preserve unaffected content. Ask for the exact file contents when the supplied evidence is incomplete. Keep unrelated work and prior history intact. Leave applying edits, Git operations, checks, approvals and integration to the caller.

Return the explanation and bounded proposals or question in readable text. Leave verification and integration to the caller.

Finish when every conflict file has a justified proposal that preserves compatible intentions, or one specific blocking question explains the evidence or owner decision needed to continue. If blocked by missing context, name the affected files and the exact missing source or decision.
