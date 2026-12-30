# Synthetic delivery runtime

Use [refundWorkspace](refund.ts) to script role answers while exercising real CLI, Git and offline checks. The [approval helper](approved.ts) supplies a synthetic independent review. It does not qualify a production reviewer. A timeout should leave an unknown charge, never a fabricated zero.

Run affected [delivery](../../component/delivery/AGENTS.md) and [recovery](../../component/recovery/AGENTS.md) cases. Scope logs, control files and interruption hooks to the current workspace. Release gates and wait for every child before deleting it.

Own `fixture.foregrounds` with `await using` and pass the deadline captured at test entry. Wait for each approved ref to reach card C before releasing either turn. On interruption, allow checker shutdown and [verify the exact names](checker-shutdown.ts) from this ledger. A closed CLI does not prove a container is gone. Never remove by name alone.
