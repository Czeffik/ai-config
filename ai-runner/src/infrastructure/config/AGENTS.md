# Wire local delivery

Read the [infrastructure guidance](../AGENTS.md) and [manual command matrix](../../../../documentation/ai-runner.md#manual-command-matrix).

- Trace a delivery step from [main.ts](main.ts) through [deliver](../../interfaces/application/delivery.ts) to [nextStep and application.apply](composition.ts). Route manual and foreground execution through the same gate. For example, both paths call `checkCandidate`. Calling the checker directly from a CLI case would skip the reservation and worker exit check.
- Extend the domain command and its accepted or rejected outcome first. Gather current facts here, pass the narrow port and map the outcome once. Keep process lifetime and cleanup in the adapter. A missing stop record leaves an attempt unresolved. Never infer permission to relaunch from an expired lease.
- In [ordinary delivery](composition-roles.ts), `assign` and `fix` build the same worker fields after separate reservations. A reviewer needs a read-only view and the exact checked tree. Keep thread binding, verified stop and usage in [role runtime](composition-role-runtime.ts). Collect worker changes only after a confirmed stop and completed turn.
- For a new report field, capture its evidence in the same SQLite snapshot as the run. Project the value after the read closes. Missing usage stays unknown. A report cannot authorize delivery.
- Exercise the real join with disposable SQLite and synthetic inputs. Follow [decision context](../../../tests/integration/conflict-role/decision-context.test.ts) to distinguish verified empty history from missing evidence. For changed routing, extend [preflight](../../../tests/component/delivery/preflight.test.ts) through the built CLI and check both entry paths, unchanged Git refs and session count on denial.

## Git observations

[System Git](system-git.ts) uses the system launcher by default. On macOS, a CLI process can call the developer tool selected by the system directly when the binary and every parent directory pass ownership and permission checks. Never use a project path or an executable selected by the caller's environment. Keep the launcher fallback when discovery fails. Run the [selection tests](../../../tests/integration/cli/system-git.test.ts) on each supported platform.

Pass an existing observation to an immediately adjacent synchronous decision when no intervening step can change it. For example, [review dispatch](composition.ts) selects a review using the same execution facts as its initial admission. Acquire fresh evidence after an await, a reservation, an external effect or a restart. Reusing an earlier worktree check after a writer exits can authorize a different commit.
