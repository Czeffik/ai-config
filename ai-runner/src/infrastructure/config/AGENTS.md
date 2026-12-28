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

## Local Java workspace

[The local workspace](local-workspace.ts) pins the physical checkout and tracked ancestors. Recheck that chain before writing or restoring a candidate file, including for a new file in an existing Java package. For example, a new `Payment.java` can go alongside the tracked `Wallet.java`. A package directory with identical contents at the same path still fails verification when its identity changes. Keep the immutable Wallet public checks on their own classpath and run submitted tests separately in offline Docker. Run the [workspace integration cases](../../../tests/integration/cli/local-workspace.test.ts).

[Local experiment wiring](local.ts) records the exact demonstration choice in the private report directory and waits for persistence before the domain can request an implementation. For example, an existing entry at `demonstration.json` stops a new decision record before any candidate edit. At report time, recheck workspace custody and mark both reported readiness fields stopped on failure. Preserve the last verified candidate as historical evidence. Exercise the [local policy integration cases](../../../tests/integration/cli/local-policy.test.ts) from `ai-runner/` with the approved `AI_RUNNER_LOCAL_JDK` image. The test scripts supply domain role replies and simulated operator choices. The workspace, decision file, report and offline Java checks use the real adapters.

## Runtime inventory

[The runtime inventory reader](runtime-inventory.ts) measures a release tree under a canonical private anchor. The trusted caller supplies the authenticated catalog, the owner, a trusted clock, and independently established canonical paths and physical identities for the anchor, release and every excluded project root. Establish exclusive custody of the anchor, the excluded project roots and their ancestry on a stable local filesystem before the call and hold it through the observation. A missing, aliased or changed project boundary makes the inventory unavailable. The path-based checks cannot protect against an untrusted concurrent directory substitution.

For example, verify an installed release by combining its physical inventory with the separate manifest and independently observed closure, native identity and platform in [runtime verification](../../domain/runtime-install.ts). An unavailable inventory supplies no absence evidence. Using a project checkout as an anchor or treating declared platform facts as measurements can let unverified content influence activation. Run the [filesystem integration cases](../../../tests/integration/cli/runtime-inventory.test.ts) from `ai-runner/` with `node_modules/.bin/vitest run tests/integration/cli/runtime-inventory.test.ts`.

## Local Java task branches

[Local task state](local-feature-state.ts) owns the private journal and repository reservation. Keep a task writer through all role waits. Acquire the repository guard only for shared effects. Record exact intent before creating a link or advancing its ref. Confirm the direct child and clean checkout before recording completion. A lost reservation or an unconfirmed role blocks further writes. Keep the report and tracked delivery store outside this authority. Run the [Counter flow](../../../tests/component/delivery/local-feature-flow.test.ts) with the local JDK image.
