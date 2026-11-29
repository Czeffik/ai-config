---
name: research-topic
description: Research a question using sources in selected languages, including a supplied collection, and summarize what the evidence supports. Use for multilingual source checks, comparisons, and cited research briefs. Translation or rewriting alone falls outside this workflow.
---

# Research a topic

## Set the brief

Identify the question, the languages to search, and the language of the report. Ask for the topic if it is missing. Use any geography, date range, source constraints, or output format the user specifies. Treat geography and language as separate choices. If the report language is omitted, use the conversation language. If search languages are omitted, choose languages suited to the question and explain the choice briefly. Clarify only when the choice would materially change the answer.

## Gather evidence

Resolve the coordinator, language researcher, and source reviewer from the [shared configuration](../../config/models.json) using the [selection rules](../../config/agent-tiers.md). Follow symlinks to this skill’s real directory before resolving relative paths. Start a separate researcher for each search language, even with a small supplied collection. Have each researcher find sources and extract the relevant evidence in the same assignment. Start with a clean context where supported and pass only the question, scope, assigned language, and permitted sources. Run in batches if needed. Identify any language for which a researcher or usable source was unavailable.

Ask each researcher to search with native terms, open sources in the assigned language, and favor original records. Request a compact evidence note per finding: claim, source link or file and locator, and the relevant passage or figure. Include dates, units, scope, provenance, and translation nuances where they affect meaning. Flag conflicting evidence or empty searches.

## Synthesize and verify

Build the draft around the research question. Link each material claim to its evidence and distinguish the source's finding from any inference across sources. Count translations, syndicated copies, and reports based on the same underlying study as one line of evidence. Explain differences in scope, definitions, or dates when they affect a comparison. Describe gaps in what the search found without generalizing them into evidence of absence.

Before delivery, start a reviewer with a clean context. When the mapped reviewer model differs from the coordinator, pass its identifier explicitly at launch and check the selection where the client exposes it. Give the reviewer only the brief, draft, and cited sources. Follow the [review rules](../../rules/review.md). Ask them to open the originals and check each conclusion against its cited passage, including translations, numbers, qualifications, and the strength of any inference. Have them return specific corrections or confirm which claims and sources they checked. When cost comparison is requested, record the effective model and usage for every participating role, including corrections and retries.

Correct, qualify, or remove affected claims. Send material revisions and their evidence back for targeted verification. Deliver the reviewed synthesis in the chosen report language, with direct links beside the findings and a brief note on actual language coverage, review outcome, and any material limits. If independent verification is unavailable, identify the outstanding check and label any draft as unreviewed.
