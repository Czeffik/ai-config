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

## Local Java experiment

For the local Java workspace, settings, context preview, dispatch, budget or task branches, follow the [Java wiring guide](local-java.md) from the same revision. Report a missing applicable guide before working on those operations.

## Runtime inventory

[The runtime inventory reader](runtime-inventory.ts) measures a release tree under a canonical private anchor. The trusted caller supplies the authenticated catalog, the owner, a trusted clock, and independently established canonical paths and physical identities for the anchor, release and every excluded project root. Establish exclusive custody of the anchor, the excluded project roots and their ancestry on a stable local filesystem before the call and hold it through the observation. A missing, aliased or changed project boundary makes the inventory unavailable. The path-based checks cannot protect against an untrusted concurrent directory substitution.

For example, verify an installed release by combining its physical inventory with the separate manifest and independently observed closure, native identity and platform in [runtime verification](../../domain/runtime-install.ts). An unavailable inventory supplies no absence evidence. Using a project checkout as an anchor or treating declared platform facts as measurements can let unverified content influence activation. Run the [filesystem integration cases](../../../tests/integration/cli/runtime-inventory.test.ts) from `ai-runner/` with `node_modules/.bin/vitest run tests/integration/cli/runtime-inventory.test.ts`.

## Trusted project worktrees

[Project Git](project-git.ts) supports a linked source checkout and verifies the owned worktree, branch, expected parent and staged tree. [The workspace](project-workspace.ts) stages only measured texts after [full projection checks](project-projection.ts). [Direct execution](project-direct.ts) runs each approved command and independent assertion in separate disposable containers. Ignored or untracked content in the task worktree invalidates the candidate. A change to the checked tree invalidates the attempt. Keep the reservation pending when the process group or effect cannot be verified. Test this boundary in `tests/integration/git/project-workspace.test.ts` with disposable Git fixtures.

[Project wiring](project.ts) reads the operator recipe and saves state before releasing the task writer. Read [governing sources](project-sources.ts) only at the pinned launcher and target revisions. Keep candidate evidence separate in the [role snapshot](project-roles.ts). Recheck the guidance digest before approval and on resume. For example, missing setup may prevent approval while a missing required tracked rule stops dispatch. Run `node_modules/.bin/vitest run tests/integration/cli/project-tasks.test.ts` from `ai-runner/`.

[Code role evidence](project-role-evidence.ts) delivers sanitized check excerpts, feedback and prior findings inline. Reviewers have no file or shell tools, and correctors have only the approved edit capability. Keep historical checks distinct from the current attempt. Reserve room for current feedback, the latest verdict and the latest writer response. Count omitted older entries. Refuse dispatch if required context cannot fit. Subject drafting needs the diff and receives no check transcripts. For example, a checked correction includes the earlier review and response alongside the new results. Use the built project task cases to inspect the submitted prompt and permissions.

[Task preview](project-preview.ts) reads the example file with the same [exact-path reader and duplicate-key JSON decoder](guidance-input.ts) as Java context. [Pinned project sources](project-sources.ts) use bounded Git blobs for both preview and dispatch. Those two paths and Java context share the [Markdown heading scanner](guidance-markdown.ts). The scanner preserves raw section slices and leaves Java checkout format refusals and directive decoding in [Java context](local-context-markdown.ts). For example, a Setext heading in task preview stays literal text while Java project context refuses the source. Run `node_modules/.bin/vitest run tests/unit/guidance-markdown.test.ts` from `ai-runner/` for the shared decoding cases.
