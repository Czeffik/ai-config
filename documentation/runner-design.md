# Local runner design

The [operator guide](ai-runner.md) covers the optional TypeScript launcher. Keep [earlier workflows](runner-recovery.md#preserve-earlier-runs) on the installations that created them.

## Public interface

The [decoder](../ai-runner/src/interfaces/cli/cli.ts) accepts help, offline model selection and project tasks. It rejects unknown commands before [dispatch](../ai-runner/src/infrastructure/config/main.ts). Model previews read the checkout's shared configuration without opening a store or starting a client. Task admission checks the local account before resolving the project. [Task syntax](../ai-runner/src/interfaces/cli/project.ts) separates consent to model calls from trust in the project's checks. A role assignment confers no Git authority.

## Git ownership

Use a trusted launcher checkout and a separate private task store. The target's committed base supplies project instructions. Its uncommitted changes stay outside the task. The [workspace adapter](../ai-runner/src/infrastructure/config/project-workspace.ts) owns the linked worktree and local task branch. A model can propose a bounded change. Only the runner can advance the branch after checks and independent review. Acceptance verifies the exact HEAD and tree and records the owner's decision locally. Integration remains a separate decision.

## Usage

The [task report](../ai-runner/src/infrastructure/config/project-report.ts) uses recorded token counts and the requested model. Observed model, effort and charged USD stay unknown. A [comparison estimate](../ai-runner/src/domain/usage/api-equivalent.ts) requires complete usage and a matching [bundled rate](../ai-runner/src/infrastructure/config/api-pricing.ts) for the model and UTC start date. It uses decimal arithmetic and retains rate provenance. Known subtotals stay separate from complete totals. Missing observations or a pending effect can leave totals unknown. Inspection has no network dependency.

## Views

### System context

In a local development environment the owner runs the optional application. Standalone skills use the shared settings independently. Only authorized live operations may consume ChatGPT credits.

```mermaid
flowchart LR
    owner[Project owner] -->|Approves and inspects| runner[ai-runner]
    runner -->|Authorized sessions| codex[Codex client]
    runner -->|Local branch| git[Git project]
    runner -->|Isolated checks| docker[Local Docker]
```

### Containers on the operator's host

The CLI is a foreground process. A private checkpoint survives process exit. The separate probe observes candidate bytes independently of output from project checks.

```mermaid
flowchart TD
    terminal[Owner terminal] -->|Invokes| cli[Node CLI]
    cli -->|Records intent and result| db[(Private SQLite)]
    cli -->|Stages measured files| tree[Git worktree]
    cli -->|Supplies scoped copy| writer[Native Codex process]
    cli -->|Frozen candidate| check[Offline check container]
    cli -->|Read-only candidate| probe[Offline probe container]
```

### Components and dependencies

The application wires adapters to [TaskPorts](../ai-runner/src/domain/project-flow.ts). The domain controls sequencing and eligibility without importing the adapters.

```mermaid
flowchart LR
    entry[CLI or typed helper] -->|Decodes| wiring[Project command]
    wiring -->|Invokes| workflow[Task workflow]
    wiring -->|Supplies| adapters[Git, SQLite, Codex and Docker adapters]
    workflow -->|Requires| ports[TaskPorts]
    adapters -->|Implement| ports
```

### Reporting components

Inspection uses the persisted task. Recomputing a local estimate requires neither a new client session nor a price refresh.

```mermaid
flowchart LR
    task[Saved calls] -->|Turn observations| report[Project report]
    rates[Bundled snapshots] -->|Dated prices| estimate[Local estimate]
    report -->|Usage and requested model| estimate
    estimate -->|Amount or unknown| totals[Turn totals]
    totals -->|Known and complete amounts| output[Status and report]
```

### Execution of an approved step

The sequence shows one attempt. On a confirmed failure the workflow can admit a bounded correction. If completion is uncertain, it preserves the reservation for [manual inspection](runner-recovery.md#recover-a-project-task).

```mermaid
sequenceDiagram
    actor Owner
    participant App as Task workflow
    participant Store as SQLite
    participant Writer
    participant Gate as Offline checks
    participant Reviewer
    participant Git
    Owner->>App: Authorize execution with project trust
    App->>Gate: Inspect local prerequisites and approved image
    break Prerequisite unavailable
        App->>Store: Save stop before reserving the role
        App-->>Owner: Restore environment and resume
    end
    App->>Store: Reserve writer
    App->>Writer: Approved scope and isolated copy
    Writer-->>App: Measured candidate after confirmed exit
    App->>Store: Save result and reserve check
    App->>Gate: Frozen candidate and recipe
    alt Confirmed pass
        Gate-->>App: Command and independent evidence
        App->>Store: Save result and reserve review
        App->>Reviewer: Verified change and evidence
        opt All required reviews approve
            App->>Store: Save decision and reserve commit
            App->>Git: Verify parent and tree, advance local branch
            App->>Store: Record exact HEAD
        end
    else Confirmed failure
        App->>Store: Record evidence for correction or stop
    else Launch refused before any create
        Gate-->>App: Confirm no start and completed cleanup
        App->>Git: Verify unchanged candidate
        App->>Store: Save matching refusal and clear reservation
        App-->>Owner: Restore environment and resume this check
    else Uncertain completion
        App-->>Owner: Inspect pending effect
    end
```

## Local package checks

Follow the [build and model preview](ai-runner.md#build-and-preview-models) and [package verification](ai-runner.md#verify-the-package) instructions. The [manifest](../ai-runner/package.json) defines the commands and direct dependencies. The [lockfile](../ai-runner/package-lock.json) records the resolved versions.

At initial selection on 2026-12-24, `typescript-eslint` 8.77.0 required TypeScript below 6.1.0, incompatible with the selected TypeScript 7.1.2. The package uses Oxlint and the Oxc parser and resolver for linting and executable boundary checks. The audit on that date reported no known advisories for the then-resolved graph. Follow the [package checks](../ai-runner/AGENTS.md#build-and-verification) for a fresh audit.

## Direct project tasks

The foreground [project workflow](../ai-runner/src/domain/project-flow.ts) controls planning, independent review, checks and one verified increment per step. A separate [project store](../ai-runner/src/infrastructure/config/project-state.ts) uses SQLite to retain the task, history and next action together. A writer lock covers effect admission through completion. Reads see the latest saved checkpoint. Every effect records its reservation first. A missing or ambiguous observation leaves the reservation pending for [owner inspection](runner-recovery.md#recover-a-project-task). The store admits only version 2 snapshots with a launcher pin and no queue field. Commands check the saved format when loading it, before allowing any effect. The writer revalidates the checkpoint under lock.

Setup and check reservations precede the private candidate copy. A confirmed `notStarted` outcome requires that the adapter attempted no container creation for the entire operation and verified cleanup. The workflow rechecks the candidate and saves the stop, refusal and cleared reservation together. [Journal verification](../ai-runner/src/domain/project-verification.ts) pairs that event with the preceding reservation, resource and approved request without advancing the command index. A crash before this save leaves the reservation pending, as does uncertainty after starting the primary command even if the probe never starts.

The approval reference binds the original Git snapshot, launcher revision, model configuration digest, [role guidance](project-guidance.md), project and requirements, ordered exact paths and plan, resolved activity assignments and provenance, limits, check recipes and execution policy. The [operator helper](../skills/ai-runner/references/operations.md) uses the same transitions as the foreground CLI. An owner confirms the exact helper request in a trusted terminal. Effect admission revalidates the operation, project, store, generation, full reference and expected HEAD, or the creation base and proposed inputs, under the relevant lock. The helper passes typed argv to the trusted launcher.

The native adapter gives an implementer or corrector an isolated copy with write permission for the approved files only. The runner verifies termination and inventories the full projection before staging the measured edits. The frozen data represents deletions with null content and empty files with an empty string. It binds the batch to the task, reference, step, attempt and expected parent. Git effects use the runner-owned linked worktree. Governing guidance stays at the approved revision. Independent planners and reviewers receive bounded read-only Git context. The independent reviewer sees the exact proposed subject after any optional drafting. The final step gets cumulative review against the original request.

The runner selects the [next check](../ai-runner/src/domain/project-gates.ts) from the approved recipe and the results for the current attempt. Each staged edit starts a new attempt with no results. A failed gate stops the sequence. The staging receipt retains any structured writer omission for the exact attempt. After checks, a known omission requires measured correction before subject drafting or review. The requested correction includes any gate failure. The completed candidate must pass every gate in order before fresh independent review.

The [check adapter](../ai-runner/src/infrastructure/checks/project.ts) verifies the approved image and local daemon policy, starts each recipe against the frozen tree in offline Docker and confirms container removal. The separate suite container runs an approved Node literal under read-only permissions. It observes candidate bytes as data. The runner checks the command and probe exits and independently hashes the probe stdout. It binds that evidence to the exact candidate, recipe, inputs and attempt. The runner resolves [review questions](project-tasks.md#resolve-review-questions) from saved observations and admits a fresh independent review of a supported rebuttal without staging another edit. The runner rechecks the tree and parent around the guarded ref update before handing back an exact verified HEAD. This evidence authorizes local project-task decisions.
