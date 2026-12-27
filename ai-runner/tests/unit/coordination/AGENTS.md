# Roles, leases and effects

Use the [unit guide](../AGENTS.md) for role admission, worktree custody, event delivery and ordinary checks. Supply an observed exit or a lease deadline explicitly. Leave actual processes, files and transaction isolation to integration tests.

For a race, start both decisions from one snapshot. Exercise both winner orders and check the losing write, retained slot and exact event count. Two successful previews alone say nothing about the winner. Avoid sleeps.

Build a fresh [check fixture](ordinary-check-fixtures.ts) for each case. Share its mutable records only between contenders in that case and discard them together.
