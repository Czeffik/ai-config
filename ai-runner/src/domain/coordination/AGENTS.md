# Attempts, effects and consumers

Extend this area for role launches, worktree custody, ordinary checker provenance and per-consumer delivery. Keep card scheduling in `delivery`, sync policy in `conflicts` and process control in infrastructure.

Compare the reserved attempt and current evidence again at effect start. A lease schedules a consumer read. Never treat its expiry as permission to repeat a model launch or ref update. Link a stopped role observation, transition and outbox event in one intent.

In the [coordination tests](../../../tests/unit/coordination), compete for one slot, change the checked subject before start and replay a completion. Verify a single start and independent acknowledgements.

For JVM ordinary checks, [the lookup](ordinary-checks.ts) supplies both the current approval at the independently observed run version and Git build facts for the exact subject. A card builds its candidate tree with verified parent metadata. A stage builds the verified committed HEAD and keeps its tree as the review subject. Compare the sealed attempt again before start, when recording the result, and when reading passing proof. A failed stage receipt can authorize a retry only for its exact subject and recipe, with separate owner authority. The reservation and settlement writers compare the verified approval under their guard and reobserve Git before updating the current gate.

An exact replay can return its historical receipt after the run advances. To exercise current proof, change the observed version, commit or revision metadata after sealing and verify that the gate refuses to promote the receipt. See the [JVM ordinary check cases](../../../tests/unit/coordination/jvm-ordinary-checks.test.ts).

Recheck worker exit or the complete card history at checker start. An earlier reservation cannot supply missing provenance. The [stage cases](../../../tests/unit/coordination/jvm-stage-chain.test.ts) exercise a lost historical observation, a changed commit with identical tree and an authorized retry.

## JVM review and stage verification

A reviewer reservation and its result each require a current approval, verified Git observations and every passing check for the same subject. Match the independent assignment and current subject against the reservation. Store the result with the version and complete checked proof under the same guard.

For example, an older stage review for the same tree cannot verify a new commit. Rebuild the current proof and compare it with the original reservation and settled review before advancing the verification pointer. Preserve the previous record and reject stale writes. Run [the card and stage review tests](../../../tests/unit/coordination/jvm-ordinary-review.test.ts).

## JVM card corrections

[Correction admission](ordinary-delivery.ts) reads the stopped worker, original attempt, settlement and the current Git observation for the selected card. Read the session and correction counts, spend and owner holds from the same run version. For example, an uncompleted reserved correction counts against its limit. A dispute or changed requirement requires an owner decision. Preserve every earlier finding due for recheck even when a later build fails.

A Must fix or Should fix finding on a card can also require correction. Verify the exact independent review reservation and settlement against the checked subject and every current passing recipe. Load both from trusted custody. The review must identify the worker and the independent reviewer. Preserve all earlier obligations. Reserve a fresh recheck ID distinct from the current trigger, check receipts, chain and prior correction evidence. Run [the review correction cases](../../../tests/unit/coordination/jvm-review-correction.test.ts) alongside the failed-check cases.

The guarded JVM reservation compares the complete evidence and counters again before recording the event. Keep the legacy writer separate. Run [the correction cases](../../../tests/unit/coordination/jvm-ordinary-correction.test.ts) to check stale evidence, absent writers, reserved attempts and version conflicts.

At verification, save the review reservation and settlement with the exact ordinary JVM stage record. [Readiness and owner acceptance](../../../tests/unit/coordination/jvm-ordinary-finish.test.ts) each require a fresh read of both records. Compare them with the retained evidence and revalidate the passing review against the live checked subject. A missing settlement or even a removed advisory blocks the write.

At JVM checker start, reread the current run, held attempt and gate independently. Recheck approval at the version observed by the effect, with live Git and stopped-worker or historical card evidence. Carry the verified approval into the guarded start write and compare it with these observations. If the result is unknown, keep the same attempt on hold for reconciliation. See [the checker effect cases](../../../tests/unit/coordination/jvm-checker-effects.test.ts).

## JVM role reservations

Supply the trusted lookup separately to [role reservation](roles.ts). Verify the durable reservation and current holds at the effect version, replay the identical active approval, and reobserve task HEAD and history. Rebuild the reviewer's proof from live Git facts and the exact check settlements. For corrections, compare the original failure and sealed build against the current observations and owner holds. Compare the returned verified JVM facts again under the effect write guard. Dispatch requires separate authority. Run [the JVM role cases](../../../tests/unit/coordination/jvm-role-reservation.test.ts).

For pre-sync and post-sync reviewer reservations, independently read the held review, isolated read-only environment, current pin and exact stage check records at the observed run version. Replay the plan approval and verify the check seals with current Git facts. Post-sync requires the recovered merge and ordered parents. A JVM reservation writer rechecks those facts before claiming the vacant effect slot. See [the sync reviewer cases](../../../tests/unit/conflicts/jvm-sync.test.ts).

The effect START gate rejects marked JVM model reservations for ordinary roles and sync reviewers. Profile classification requires independent custody, including for reservations created before the marker. Composition must verify the approved profile and exact held attempt under the write guard before granting any model START. Wiring the JVM sync reviewer reservation writer requires that custody.

## JVM commit reservation

Before [reserving a commit](ordinary-delivery.ts), recheck the passing review against its independently loaded settlement and original reservation. Require the exact approved card, checked build, stopped worker and contributor inventory. Compare those retained records again under the reservation guard. For example, a matching receipt with a missing settlement cannot justify a commit. Run [the card commit cases](../../../tests/unit/coordination/jvm-ordinary-commit.test.ts).

## Classify ordinary model starts

[The start decision](model-start.ts) needs an independently verified profile identity and exact held slot at the effect version. A missing JVM marker cannot identify a legacy reservation. Unknown or contradictory observations block start. Only verified v1 can reach the existing effect gate, with a second classification comparison under the write guard. All JVM model starts remain blocked pending qualification and explicit activation. Composition must supply this trusted observation and guarded writer before switching ordinary model starts to this entry point. Run [the model start cases](../../../tests/unit/coordination/jvm-model-start.test.ts).

At [Git effect start](effects.ts), validate the same reserved slot and its own ref hold. No other held reservation can substitute. Keep the original preparation version and independently observe the current approval and version. Recheck all passing recipes, exact review reservation and settlement, stopped worker and worktree. Re-derive the child ID, parent, tree and task ref from the live candidate and original preparation metadata. The child object may still be absent before Git advance. A move after validation must conflict at the guarded write. If the result is uncertain, reconcile the original attempt. Run [the deferred commit tests](../../../tests/unit/coordination/jvm-commit-effects.test.ts).

## Publish an offline collection

[Publication](offline-publication.ts) must claim both the attempt ID and the canonical destination under one guard. Authenticate the owner and exact preview there. Only the successful new claimant may stage a collection. Only the JVM source operation may fetch. The runtime preview identifies the physical source inventory. Independently recompute the staged content digest against the reviewed package digest or JVM collection digest. The stage identifier, physical directory identity and inventory seal must survive the move to the approved location. Verify the same content and physical identity again on replay.

Under the publication guard, recheck current approval, verified scope, bounds, destination custody and the sealed stage. Atomically expose one complete collection with its retained evidence. An exact completed replay requires fresh observation of that collection and returns the original evidence without further staging. For example, an uncertain claim must keep both keys held for reconciliation even if the caller never saw a successful write. Exercise the [publication races and recovery cases](../../../tests/unit/coordination/offline-publication.test.ts).
