# Target synchronization

Follow [infrastructure](../AGENTS.md). Reuse GitSession. Extend merge.ts for preview decoding, checkout.ts for writer evidence and codex.ts for read-only proposal transport. The domain decides whether synchronization may proceed. Verify both pinned refs in one transaction and update only the task ref. Never treat a proposal as approval or repair unfamiliar files after interruption.

Use [Git scenarios](../../../tests/integration/target-sync) with diverged disposable branches and [conflict fixtures](../../../tests/integration/conflict-role) for proposal mapping. Verify stale pins, ambiguous conflicts, exact parent order, unchanged main and recovery with and without matching writer evidence.
