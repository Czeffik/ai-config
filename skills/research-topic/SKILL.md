---
name: research-topic
description: Investigate a question, compare alternatives or reconcile sources into a cited answer. Use for research across topics, supplied documents or languages. Skip simple lookups, rewriting and translation alone.
---

# Research a topic

## Scope the question

Establish the question, allowed sources, dates, geography and output. Clarify material ambiguities only. Choose search languages independently of geography and report language. Reply in the conversation language unless specified otherwise.

## Divide the work

- Honor explicit coverage, team and review requests. Otherwise check the scope first. For a narrow question or sources small enough for one short read, skip worker setup and go straight to evidence, even across topics.
- For larger briefs, give each independent investigation a fresh researcher. Split by topic, product, jurisdiction or language where evidence separates. Parallelize within capacity. Resolve prerequisites before dependent searches.
- Follow symlinks on `SKILL.md` itself and resolve references from the source file's directory. Resolve needed roles (`coordinator`, `researcher`, `source_reviewer`) via the [selection guide](../../config/agent-tiers.md) and [role settings](../../config/models.json). Pass the selected model and mapped effort for each launch and confirm both where exposed.
- Start each worker with a clean context. Send only its question, constraints, permitted sources and evidence format. Restrict it to relevant files or sections when known. Prohibit further delegation. If isolated workers are unavailable, disclose this and work directly unless delegation is required.

## Collect and reconcile evidence

Use native terms and open primary sources where possible. Return compact notes with each claim, link or file, precise locator, supporting passage or figure and qualifications. Preserve dates, units, scope and translation nuances. Flag conflicts and gaps. Stop when supported or further permitted searches are unlikely to help.

Wait for researchers' notes before checking delegated topics. Use returned passages, reopening originals for gaps, conflicts or weak support. Reconcile dates and definitions. Separate evidence from inference. Identify translations, copies and shared underlying studies explicitly when comparing sources. Count each original once. Limit negative findings to the search performed.

## Verify and finish

Verify that each material claim and qualification is supported at the exact location cited. Preserve all relevant locators when summarizing. Apply [review scope](../../rules/review-scope.md). When required, give a fresh independent [reviewer](../../rules/review.md) the brief, draft and citations to check against the originals, including numbers, provenance and omissions. Correct or qualify claims and obtain targeted re-review of material revisions.

Finish when every requested question has a supported answer or a specific evidence gap, all assignments are accounted for and required checks have passed. Deliver the synthesis with citations beside findings, relevant coverage limits and actual review status. If a required assignment or check is blocked, label the result partial and name what remains. For cost comparisons include actual models, usage, retries and corrections across the whole team.
