# Plan lifecycle

Extend these decisions for the card graph, immutable revisions, planning questions, independent plan review and human approval. Execution blockers belong in `delivery`. Keep digest calculation and persistence behind supplied functions or ports.

Bind a saved revision to its full plan, profile and Git baseline. A requirement change invalidates the current plan. Never carry an old approval to a replacement or reinterpret legacy snapshot bytes using the current encoding.

`attachDraftReview` and `approveDraftPlan` in [the lifecycle](lifecycle.ts) consume trusted current state and independently verified draft settlement. Bind the reserved review scope to `draftReviewQuestionsDigest` of the complete question history from the reservation snapshot. A same-tick question or answer change invalidates the review even when the plan reference is unchanged. Check the settled charge against the approved draft allocation. Keep the full receipt with the reviewed JVM revision so advisory findings survive approval and replanning. Supply the current storage version, observed baseline and exclusive fresh-thread custody on each decision, including replay. Approval additionally needs authenticated human proof bound to the exact plan and review. Parsing a receipt or echoing its claims as observations cannot establish trust.

A recorded JVM decision still needs an issuer and an atomic persistence adapter. Compare the full predecessor state and version when storing the outcome. A validated replay returns existing state and needs no write. The legacy review, approval and execution paths have no JVM authority.

Use the [plan tests](../../../tests/unit/plans) to reject cycles, stale question generations and self-review before applying a transition. Compare the previous state, revision and event on success and cover a conflicting write.
