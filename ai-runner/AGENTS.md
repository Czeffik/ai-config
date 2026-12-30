# Working on the optional runner

Read the root [project instructions](../AGENTS.md), [collaboration](../rules/collaboration.md), and the applicable rules linked there. The [runner design](../documentation/runner-design.md) covers boundaries and evidence. The [operator guide](../documentation/ai-runner.md) covers the public launcher and test levels.

Keep interfaces responsible for triggers and responses, domain decisions and required ports independent of I/O, and infrastructure responsible for external effects. Domain commands return immutable outcomes, including rejection. Test behavior before implementing it; use doubles for domain ports and preserve the architecture checks for cycles, adapter bypass and forbidden domain dependencies. Extend the relevant suite and fixtures before making it a gate.

## Local project tasks

Use [the project task guide](../documentation/project-tasks.md) for trusted Git projects, including this checkout. Keep the launcher separate from the task worktree. Only an explicit local decision authorizes the reviewed scope and only a trusted invocation can start isolated offline checks. The checked-in recipe permits planning until a reviewed image and independent assertions are configured. Use disposable fixtures for automated tests. Run `npm --prefix ai-runner run test:project` for focused checks including the [assembled task cases](tests/component/delivery/project-task.test.ts).

For [guidance delivery and offline preview](../documentation/project-tasks.md#preview-guidance-offline), keep the [resolver](src/domain/project-guidance-resolver.ts) independent of I/O. Preview and dispatch share the [section map](src/domain/project-guidance-map.ts). Check the [actual submissions](tests/fixtures/project-submission.ts) against the frozen case and matching preview. Change the section mapping and its tests together when standalone headings or obligations change. For example, a correction must retain the approved assignment when the proposed change rewrites that assignment. Verify the [preview cases](tests/integration/cli/project-guidance.test.ts) with `test:project`.

## Local Java experiment

Keep the [interactive experiment](../documentation/ai-runner.md#run-a-local-java-experiment) separate from production authority. [Local wiring](src/infrastructure/config/local.ts) supplies selected files and the approval prompt to [the workflow](src/domain/local.ts). Only the workspace adapter may apply approved edits. For example, return a new test file in an edit batch and include its unstaged diff in review. Never convert CLI output or a local check to a delivery receipt. Run the [workflow tests](tests/unit/local.test.ts) and [workspace tests](tests/integration/cli/local-workspace.test.ts) offline. A live demonstration needs explicit user authorization and a disposable checkout. Use the [local review history guide](src/domain/review/history/AGENTS.md) for candidate comparisons and the [private adapter guide](src/infrastructure/review-history/AGENTS.md) for interruption evidence.

For [task branches](../documentation/local-java-branches.md), use the [local branch workflow](src/infrastructure/config/local-feature.ts) to keep candidate edits in the reserved linked worktree. Match the private journal to Git before recovering an interrupted effect. Only a separate, freshly authorized resume may start another model call. Integration requires the owner’s maintenance window and terminal confirmation of the exact revisions. Follow the [built CLI test guide](tests/integration/cli/AGENTS.md) for admission and recovery proof and use disposable repositories for all fast-forward cases.

## Where changes belong

Read the [source guide](src/AGENTS.md) before changing an operation, the [test guide](tests/AGENTS.md) for proof at the affected boundary and the [script guide](scripts/AGENTS.md) when changing dependency checks. Use the local guide in the directory you edit. Read both sides when a port or its evidence changes.

Keep a rule at the nearest common parent. A child guide explains the problem, exclusions, a local tradeoff, a correct example, a failure to avoid and the smallest useful check. Link to commands and shared constraints. Update the guide alongside changes to ownership, trusted inputs, effects or verification. Give new domain and adapter directories their own examples. Keep fixture setup and cleanup documented with the relevant test dependency.

### Scope for a runner assignment

[Role guidance](src/infrastructure/config/composition-role-context.ts) comes from the approved Git revision. A role can read up to 32 guidance files, up to 16 KiB each. The 64 KiB total includes the instruction, headings and linked rules. Review the union of all card paths before approving a stage. Splitting cards within one stage leaves the same combined scope for its reviewer.

For example, plan two independently verifiable stages when persistence and usage import can ship separately. The paths below are relative to `ai-runner/`.

| Stage                             | Production scope                                            | Test scope                                                 |
| --------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------- |
| Store a record and prove rollback | `src/infrastructure/sqlite/**`                              | `tests/integration/sqlite/**`                              |
| Reconcile imported charges        | `src/domain/usage/**`, `src/infrastructure/usage-import/**` | `tests/unit/usage/**`, `tests/integration/usage-import/**` |

Include any affected shared files explicitly. Recheck the combined guidance whenever a path or rule changes. A scope such as `ai-runner/**` exceeds the file limit here. If the context cannot fit, keep the required evidence and ask the owner to approve smaller stages. Keep a single invariant and its tests together. Never omit instructions or raise the limits to make a review fit.

## Build and verification

Use the Node patch in [.nvmrc](.nvmrc). From the repository root, install and check the package with:

```sh
npm --prefix ai-runner ci
npm --prefix ai-runner audit --audit-level=low
npm --prefix ai-runner run build
npm --prefix ai-runner run check
```

When the affected suite applies, run its command from the repository root:

```sh
npm --prefix ai-runner run test:unit
npm --prefix ai-runner run test:integration
npm --prefix ai-runner run test:component
npm --prefix ai-runner run test:contracts
npm --prefix ai-runner run test:docker
```

Empty suites are not evidence of coverage. Use disposable fixtures, isolated homes and no live credentials or paid model traffic for checks. The package is optional: editing or testing it must not activate global configuration or install dependencies through the rules installer. Keep generated files out of Git.

For [fast feedback and timed end-to-end coverage](tests/AGENTS.md#feedback-time), run `npm --prefix ai-runner run test:fast` and `npm --prefix ai-runner run test:e2e` separately. The complete end-to-end run requires a local checker image. Keep the existing individual commands for focused diagnosis and the explicit Docker and native integration runs.
