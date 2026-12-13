---
name: research-topic
description: Investigate a question, compare alternatives or reconcile sources into a cited answer. Use for research across topics, supplied documents or languages. Skip simple lookups, rewriting and translation alone.
---

# Research a topic

## Scope the question

Identify the requested conclusions, sources allowed, dates, geography and output format. Ask for a missing question or a choice that materially changes the answer. Default to the conversation language for delivery. Select search languages separately from geography and report language. Honor explicit coverage, delegation and review requests.

## Divide the work

- Handle a narrow question, closely related evidence or facts already at hand directly. Multiple editions alone need no extra workers.
- By default, assign each independent question to a separate researcher. Split by topic, product, jurisdiction or language where it separates the evidence. Work in parallel within available capacity. Resolve prerequisites before dependent searches.
- Follow symlinks to this skill's real directory. Resolve active roles (`coordinator`, `researcher`, `source_reviewer`) through the [selection guide](../../config/agent-tiers.md) and [role settings](../../config/models.json). Use only the roles needed. Confirm actual model selections where exposed.
- Start researchers with clean contexts. Send only the assigned question, relevant constraints, permitted sources and evidence format. Request direct research without further delegation. If isolated workers are unavailable, disclose this and work directly unless delegation is required. Report any required assignment that could not run as blocked.

## Collect and reconcile evidence

Search with native terms when useful. Open primary sources where available. For each finding return a compact note with the claim, link or file and precise locator, supporting passage or figure, and material qualifications. Preserve dates, units, scope and translation nuances. Flag conflicts and gaps. Stop the assignment when the question is supported or further permitted searches are unlikely to resolve it.

Wait for the notes before checking delegated topics. The coordinator checks claims against the returned passages and opens originals selectively for gaps, conflicts or weak support. Avoid repeating a researcher's search. Reconcile dates and definitions. Distinguish findings from inference. Identify translations, copies or common underlying studies explicitly when comparing sources. Count each underlying record once. Limit negative findings to the search performed.

## Verify and finish

Verify coverage and citations. Apply [review scope](../../rules/review-scope.md). When required, give a fresh independent [reviewer](../../rules/review.md) the brief, draft and citations to check against the originals, including numbers, provenance and omissions. Correct or qualify claims and obtain targeted re-review of material revisions.

Finish when every requested question has a supported answer or a specific evidence gap, all assignments are accounted for and required checks have passed. Deliver the synthesis with citations beside findings, relevant coverage limits and actual review status. If a required assignment or check is blocked, label the result partial and name what remains. For cost comparisons include actual models, usage, retries and corrections across the whole team.
