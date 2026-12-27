# Wire local delivery

Read the [infrastructure guidance](../AGENTS.md) and [manual command matrix](../../../../documentation/ai-runner.md#manual-command-matrix).

- Trace a delivery step from [main.ts](main.ts) through [deliver](../../interfaces/application/delivery.ts) to [nextStep and application.apply](composition.ts). Route manual and foreground execution through the same gate. For example, both paths call `checkCandidate`. Calling the checker directly from a CLI case would skip the reservation and worker exit check.
- Extend the domain command and its accepted or rejected outcome first. Gather current facts here, pass the narrow port and map the outcome once. Keep process lifetime and cleanup in the adapter. A missing stop record leaves an attempt unresolved. Never infer permission to relaunch from an expired lease.
- In [ordinary delivery](composition-roles.ts), `assign` and `fix` build the same worker fields after separate reservations. A reviewer needs a read-only view and the exact checked tree. Keep thread binding, verified stop and usage in [role runtime](composition-role-runtime.ts). Collect worker changes only after a confirmed stop and completed turn.
- For a new report field, capture its evidence in the same SQLite snapshot as the run. Project the value after the read closes. Missing usage stays unknown. A report cannot authorize delivery.
- Exercise the real join with disposable SQLite and synthetic inputs. Follow [decision context](../../../tests/integration/conflict-role/decision-context.test.ts) to distinguish verified empty history from missing evidence. For changed routing, extend [preflight](../../../tests/component/delivery/preflight.test.ts) through the built CLI and check both entry paths, unchanged Git refs and session count on denial.
