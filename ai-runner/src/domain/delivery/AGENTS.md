# Card delivery and handoff

Extend this area for card selection, blocking questions, correction obligations, integration proofs and handoff. Keep assignment of effect slots in `coordination` and the classification of findings in `review`.

Select from current dependencies and worker facts. A stopped blocked card can leave independent work eligible. A later failed check can trigger a correction that still owes a recheck of earlier findings. Never infer the latest trigger from the presence of a recheck ID. Require fresh evidence for the corrected tree. Readiness leaves acceptance to the owner.

Exercise [scheduling](../../../tests/unit/delivery/scheduling.test.ts) and the [correction ledger](../../../tests/unit/delivery/correction-ledger.test.ts). Assert stale subjects and missing rechecks prevent commit.
