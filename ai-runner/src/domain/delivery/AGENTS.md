# Card delivery and handoff

Extend this area for card selection, blocking questions, correction obligations, integration proofs and handoff. Keep assignment of effect slots in `coordination` and the classification of findings in `review`.

Select from current dependencies and worker facts. A stopped blocked card can leave independent work eligible. A later failed check can trigger a correction that still owes a recheck of earlier findings. Never infer the latest trigger from the presence of a recheck ID. Require fresh evidence for the corrected tree. Readiness leaves acceptance to the owner.

Exercise [scheduling](../../../tests/unit/delivery/scheduling.test.ts) and the [correction ledger](../../../tests/unit/delivery/correction-ledger.test.ts). Assert stale subjects and missing rechecks prevent commit.

## Single-request relay authority

[Relay admission](relay-admission.ts) consumes a previously authorized hold for a single upstream request. Supply the verified current attempt and authenticated capability independently from the request. Include settled usage across every revision and all other open holds for both allocations. For example, a retry needs its own request identity and funded hold even when the previous operation timed out. A subscription, estimated amount or an unresolved effect cannot supply spending authority.

The compare-and-swap port must recheck the complete snapshot, time and uniqueness before durably recording consumption. Only a fresh authorized result permits a send. Preserve uncertain writes for inspection. Run the [in-memory dispatch cases](../../../tests/unit/delivery/relay-admission.test.ts) before connecting an adapter.
