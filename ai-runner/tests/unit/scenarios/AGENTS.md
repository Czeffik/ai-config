# Decisions across a run

Use the [unit guide](../AGENTS.md) for sequences where one domain outcome supplies evidence for the next. Keep individual validation tables in the owning unit suite. Reserve public CLI behavior and real recovery for component tests.

For restart, pass the previous store to [openRun](ordinary-delivery-fixture.ts), check the restored state against a saved snapshot and compare its identity with the original store. Reusing the live store can conceal leaked state. Check which work resumes, what stays blocked and whether event and attempt counts change.

Use one private ledger per case. Share it only across the intended steps, then discard all runtime instances.
