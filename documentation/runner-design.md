# Local runner design

The optional TypeScript application coordinates approved local deliveries. The [operator guide](ai-runner.md) covers the public launcher, profile setup and workflows. Existing legacy runs keep their original checkout, worktrees and storage. The rules installer publishes procedures and leaves the application build to the owner.

The [direct project workflow](#direct-project-tasks) covers local tasks created with `ai-runner task`.

The [local Java experiment](ai-runner.md#run-a-local-java-experiment) has its own lifecycle. The operator authorizes ChatGPT usage in an interactive terminal and approves the reviewed paths before edits. The CLI supplies file content to fresh, read-only Codex sessions, applies structured edits locally and checks a copy in offline Docker. The default experiment leaves uncommitted changes for inspection.

The [local context composition](../ai-runner/src/infrastructure/config/local-context.ts) loads one pinned project and resolves all six roles for the inspection workflow. The budget-only preview needs no repository. Branch creation and resume retain their own saved role settings and journal. [Dispatch](../ai-runner/src/infrastructure/config/local-calls.ts) checks the project pin and applies the selected projection to the workflow's explicit scope, attempt and template byte count. The workflow includes [review history](ai-runner.md#inspect-local-review-history) before dispatch. Baseline preserves this message. Team adds role and project guidance as separate text. Dispatch checks the combined prompt and schema against the history packet limit again after adding guidance. The private manifest records the forecast before any session, and dispatch records safe measurements for each concrete projection. The adapter passes those inputs to the existing budgeted launcher. It records reservations before preparation and preserves admission immediately before exec. Actual model and effort remain unknown without independent evidence.

In [branch mode](local-java-branches.md), an owner-only journal reserves the task ref and linked worktree before Git changes. The workflow binds each assignment, tested tree and independent review to an exact direct-child commit before releasing a dependent assignment. It records Git intent before the effect and confirms the result before advancing. Recovery compares intent with the actual repository, worktree and writer evidence. Uncertain effects require manual inspection. Resuming model work requires renewed execution and credit authorization.

Ready branches require a fresh offline check and separate owner confirmations for a local fast-forward. The first confirmation covers the repository-wide maintenance window. The second binds the task, journal version, exact refs, commits and tested tree. A repository guard coordinates runner writers. The owner pauses independent tools because they can still race the final worktree registration check. The Git transaction verifies the feature tip and advances only local main by comparing the original main ref. Local evidence remains private to this workflow. The design below describes registered deliveries.

## Profile and CLI

Registered execution requires a version-1 profile with OpenAI/Codex roles. The [version-2 JVM profile](ai-runner.md#jvm-draft-compatibility) supports draft inspection only. An approved plan binds the profile, exact target, runtime and policy identities. It must include implementer and independent reviewer provider, client, model and effort settings, identity, allowed paths, checker digest and image ID, exact argv and mandatory assertions for each card and stage, and explicit limits for sessions, corrections, notifications, conflicts, timeouts, outputs, process counts and budget. Each card declares allowed file patterns that must exactly appear in the profile allowlist; the trusted adapter also checks resolved paths and symlinks before effects. The initial pattern syntax accepts relative paths and `*`, not arbitrary glob constructs. Candidate preparation, usage, review and worktree consumers each have an approved process count; zero pauses a consumer and their sum must fit the approved process limit. A changed input requires a new plan reference and human approval. Unsupported versions, secrets, unknown checks and free-text command execution are rejected. Each approved check has a unique recipe ID and explicit card or stage scope, even when assertions match. Check IDs denote fixed recipes, not executable text supplied by a model. `npm-test` is the initial synthetic recipe: argv `["npm", "test"]`, `exit-zero` and an independently observed file SHA-256 assertion. That example does not establish that an arbitrary test suite proves a business outcome. A checker must independently observe the exit and candidate; printing a pass is not a receipt.

The [manual command matrix](ai-runner.md#manual-command-matrix) lists current authority requirements and legacy differences. Manual and foreground operations use the same validation, ownership, approval and evidence rules while active, stopped or recovering. Preview reports the plan reference and requested runtime version without loading the runtime or launching a model. After approval, an uncertain effect, exhausted budget or ineligible assignment can block preview. Live execution requires the exact approved reference, trusted runtime and explicit authorization.

The checker passes an approved argument vector directly to a fixed executable. Paths resolve against the isolated candidate and are checked for escapes and symlinks.

Only an authenticated human operator may approve a plan, answer consequential questions, authorize a retry or reconciliation decision, and accept a verified revision. Model text and external Git state cannot supply this authority. While stopped, manual commands still require the same authenticated authority, ownership and trusted receipts; forged passes and self-reviews reject. During recovery, operations with uncertain effects reject until reconciliation establishes safe current state. Read-only inspection remains available. A stale reference, ownership mismatch, uncertain effect or missing authority rejects before side effects.

## Domain operations

Every business command returns one immutable accepted or rejected outcome. Commands validate all available facts before requesting effects. A transition port receives an intent and commits state, attempt evidence and the event atomically; technical failures are not fabricated business outcomes. Inputs include the run and plan reference, expected current state and ownership, and evidence IDs appropriate to the operation. Accepted outcomes link the committed transition and evidence; rejections give a reason and do not authorize a prohibited effect. The executable version-1 shapes and synthetic acceptance and rejection pairs are in `ai-runner/src/domain/` and `ai-runner/tests/contracts/`. The `RoleTransitionPort` receives the transition ID, plan reference, expected state version, attempt, outcome, event ID and evidence IDs. The SQLite adapter records these together or rejects a stale transition. The pure check, review and usage classifiers use supplied facts. The reporting adapter joins segmented observations to declared attempt and session inventory, preserving unknowns.

| Outcome | Verification recipe |
| --- | --- |
| Accepted check example | Confirm zero observed process exit and the digest of the candidate file independently observed against the pinned expected digest. A printed pass is irrelevant. |
| Rejected check example | Change the observed digest or exit status; the classifier returns `rejected` and creates no receipt. |
| Passed review example | Confirm worker and reviewer identities differ and every finding is Nice to have. |
| Blocked review example | Supply either Must fix or Should fix; both block. A self-review returns `rejected`. |
| Clarification | Bind the answer to the same question ID and generation; the affected work can be reconsidered. |
| Requirement change | Bind the answer to the same generation and reopen planning. A stale generation rejects. |
| Role transition | Verify run, plan, expected state version, attempt, event and evidence identities; the store commits the state, evidence and outbox event together or rejects without a partial change. |
| Reported usage | Join the owner-declared session inventory to observations; identical reimports count once, conflicting observations reject, and missing observations stay unknown. An attested absence is distinct from an unknown participant. |
| Rejected usage | Supply a conflicting amount, role or session outside the declared inventory; the example rejects rather than omitting it. |
| Reservation | Verify the run, approved plan, role, card or stage, owned worktree and remaining limits; persist the unique attempt before launch. A duplicate or uncertain reservation does not launch again. |
| Sync | Verify explicit policy, task HEAD and pinned main tip, distinct parents, approved scope, a distinct matching passing receipt for every applicable approved recipe, and independent review; stale inputs or uncertain effects pause. |
| Commit | Verify durable intent, exact parent and tree, one distinct matching passing receipt for each approved card recipe, and independent review receipts before one direct-child commit. The intent binds recipe IDs to receipt IDs; coverage validation is not proof of receipt provenance or authorization to perform the transition. On restart compare the actual object to the intent; ambiguous state pauses. |
| Delivery | Verify event and consumer identities, atomically committed outcome and evidence, and durable delivery state; redelivery must not duplicate effects. |
| Reconciliation | Inspect durable intent and independently observed effect for the same run and attempt. Unknown or conflicting observation pauses; an inspection shape alone does not establish an effect. |
| Human attestation | Confirm a human caller and the exact reviewed plan or verified HEAD through trusted authority; a valid shape or free-text statement is not proof of authorization. |

## Event delivery

A single foreground supervisor owns each run; local consumers can be scaled, paused and restarted independently. Delivery is at least once, with a durable identity for each event and consumer. Duplicate observations are distinct from uncertain effects; loss of a lease alone never authorizes a repeated model launch, Git change or cleanup. A durable reservation precedes a model launch. Duplicate deliveries, competing consumers and crashes must not silently launch twice, commit twice or double-count usage. Delivery state and role outcome commit together. Slow telemetry cannot stall unrelated work. There is no model session for polling, coordinating or waiting.

## Role isolation

Implementers receive isolated owned worktree views and allowed files. Reviewers receive read-only candidate views and must be independent of the worker. A structured finding identifies its reviewed reference and tree, scope, location, severity, priority, rule, trigger, impact, evidence, reproduction and expected resolution. Only the trusted application controls Git and runner state. Run mandatory checks only after confirmed worker exit, in disposable offline Docker against a copy of the exact candidate. Stop on uncertain effects rather than retrying or substituting a role silently.

## Check evidence

A check receipt identifies the run, approved plan, card or stage and card ID when applicable, unique recipe ID, attempt, candidate tree or HEAD, checker digest, image ID, exact argv, required assertions, observed execution and result. The trusted consumer must select the recipe from the approved profile and compare run, plan, scope, card, recipe ID, name, argv and assertions, as well as candidate, checker and image identities, before relying on a receipt. The expected context includes the exact attempt, candidate, checker digest and image ID. A matching failed observation is evidence of failure and never authorizes a pass. Identical assertions do not make card and stage evidence interchangeable. The application creates it from trusted independent observation. A printed pass, a free-text legacy `check` or an external Git change cannot create one. Failure requires correction and fresh checks; a stage failure pauses for the owner. The [Docker integration tests](../ai-runner/tests/integration/checks/offline-checker.test.ts) exercise the checker with a reviewed local image when [explicitly enabled](ai-runner.md#verify-the-package).

## Git ownership

A card can yield one verified direct-child local commit after fresh checks and independent review. Commit intent and exact object and parent identity are durable before the effect; recovery accepts an interrupted commit only when it matches that intent. Never push, merge to main, rebase user branches or remove unrelated files. If explicitly approved, task-side synchronization merges the pinned local main tip into the task branch as a separate two-parent operation; true conflicts go through the [conflict procedure](../skills/resolve-conflict/SKILL.md) with the approved implementer settings and base, task HEAD, pinned main tip, approved scope, task intent, conflicting hunks and relevant target history; checks and independent review repeat. Stale input or ambiguous effects pause for the owner.

## Review

Both Must fix and Should fix block commit and handoff; Nice to have is advisory. Bounded automatic card correction consumes a correction allowance and requires fresh check and independent review receipts. Disputed material findings and exhausted limits pause for the owner. Stage review is independent, and human acceptance is separate from readiness.

## Usage

The installed `@openai/codex-sdk` 0.180.0 `dist/index.d.ts` lines 195–230 expose token usage on `turn.completed`; `turn.failed` carries an error without usage. These event shapes do not report observed model or effort, context size, price, or failed-turn usage. Treat those observations as unknown unless independently sourced; requested settings are not observed settings. The package README states that threads persist in `~/.codex/sessions`, and `dist/index.js` lines 198–203 show inherited process environment by default. The Codex adapter supplies an explicit minimal environment and isolated HOME. The trusted runtime verifies containment and release of scoped credentials. Synthetic fixtures use no live credentials.

The private report joins the expected attempt and session inventory to local evidence, including failures, retries and corrections. It shows input, cached input, output and reasoning tokens where measured. Cached tokens are part of input and reasoning tokens are part of output. Missing measurements stay unknown. Reporting counters requires a verified SDK stop and matching committed usage receipt. The runtime verifies both thread indexes and the original thread owner before recording the capture witness. That witness can recover counters for the same attempt if an index later changes. If no capture witness was recorded, recovery needs both current thread indexes and matching ownership. A fresh charge lookup always requires current ownership and both current indexes. [Private report fields and selections](ai-runner.md#token-usage-and-api-equivalents)

Each API equivalent uses exact decimals and an immutable Standard short-context text rate record matched to the attempt's verified UTC start day. The report uses the observed model when available and labels any requested-model fallback. A stop after midnight keeps its start-day rate. A later retry gets its own date. The private catalog retains the price date, acquisition time, model, source, tier, rates and source fingerprint. Reports show provenance with opaque model and fingerprint aliases. Missing counts or matching rates leave the estimate unknown. Known estimates sum once per segment and incomplete coverage leaves the full total unknown.

Only `refresh-prices --authorize` sends a request to the official OpenAI pricing table. It fetches the public table for the observed UTC day. The runner also reads bundled rates and accepts an authorized offline import of a documented, dated copy of the official table with its matching digest. Imports preserve the price date and record acquisition time separately. The catalog rejects conflicting records for the same model and day. Reports and exports read a local snapshot without network traffic. Preview, doctor and role operations have no price refresh path. The estimate grants no spending or launch authority.

External planning and plan-review observations bind to the exact approved plan and their own session and segment identities. Repeat imports of identical evidence count once. Independently observed charges and historical estimates retain their own evidence. The owner can select a session, card, role or run and export the same private projection. [External usage binding](ai-runner.md#external-planning-and-coordinator-usage)

## Recovery

On explicit restart, reconcile durable reservations, attempts, questions, limits and effects before any launch. Show unresolved questions again. A clarification releases affected work; a requirement change reopens planning. Preserve uncertain work and request an owner decision rather than delete or repeat an effect. Independent unblocked work may proceed. Final handoff names the exact verified HEAD and waits for human acceptance.

## Views

These views cover registered delivery. The system context shows the owner and external systems. The single-machine design uses private host-local SQLite and local processes, avoiding a shared service at the cost of host-local availability and operator-managed backup. It does not write the legacy Docker volume.

```mermaid
flowchart LR
  owner[Owner] -->|Approves, operates and accepts| runner[Local TypeScript runner]
  runner -->|Shows private usage and estimates| owner
  issuer[External review integration] -->|Records verified plan review| runner
  runner -->|Starts reserved role attempts| model[External model provider]
  runner -->|Checks and records exact candidates| git[Local Git repository]
  runner -->|Fetches only on authorized refresh| pricing[Public OpenAI pricing table]
```

The container view is scoped to one host. Separate supervisor processes use separate run ownership while a private store coordinates durable state. The offline checker is disposable and receives a candidate copy. The CLI writes an export to a new private file on owner authorization.

```mermaid
flowchart LR
  owner[Owner] --> cli[Local CLI and supervisor]
  cli -->|Stores plans, evidence and dated rates| store[(Private SQLite)]
  cli -->|Writes authorized export| report[Private JSON report]
  cli --> git[Git worktrees]
  cli --> roles[Isolated role processes]
  cli --> checker[Disposable offline checker]
  roles --> provider[Model provider]
  checker --> evidence[Check evidence]
  evidence --> cli
```

The component view shows the intended dependency direction. Interfaces invoke domain commands and infrastructure adapters implement ports. Infrastructure controls effects and never gives role processes direct runner state ownership.

```mermaid
flowchart LR
  cli[CLI and supervisor interfaces] --> domain[Domain commands and outcomes]
  domain --> ports[Domain ports]
  adapters[Infrastructure adapters] --> ports
  adapters --> store[(SQLite)]
  adapters --> git[Git]
  adapters --> checker[Offline checker]
  adapters --> sdk[Model SDK]
```

The reporting component view follows local evidence. Delivery report composition reads the inventory, observations and saved rate records from one SQLite snapshot. It validates the saved and bundled rates together. The private projection preserves available token and charge evidence if price evidence is missing or invalid.

```mermaid
flowchart TD
  runtime[Trusted role runtime] -->|Records stop and thread witness| store[(Private SQLite)]
  prices[Comparison price adapter] -->|Adds validated dated rates| store
  store -->|Supplies evidence and saved rates| composition[Delivery report composition]
  bundled[Bundled rate snapshots] --> composition
  composition -->|Supplies selected evidence and rates| projection[Private report projection]
  projection -->|Reconciles usage and estimates| usage[Domain usage and API equivalent]
```

The sequence follows one card through registered delivery with target synchronization disabled. It starts with a saved draft. A [trusted issuer](ai-runner.md#independent-plan-review-prerequisite) records the passing plan review before approval. The stage must pass its own checks and review before handoff.

```mermaid
sequenceDiagram
  actor Owner
  participant Issuer as External issuer
  participant Runner
  participant Store as Local SQLite
  participant Worker
  participant Checker as Offline checker
  participant Reviewer
  Issuer->>Store: Record passing review of saved plan
  Owner->>Runner: Attach review receipt
  Owner->>Runner: Approve exact plan
  Owner->>Runner: Explicitly start approved run
  Runner->>Store: Reserve implementation attempt
  Runner->>Worker: Start isolated implementation
  Worker-->>Runner: Exit and candidate
  Runner->>Checker: Check exact candidate copy
  Checker-->>Runner: Independently observed result
  alt Check failed
    Runner->>Store: Record failed result and event
    Runner-->>Owner: Report correction or pause
  else Check passed
    Runner->>Store: Reserve independent review attempt
    Runner->>Reviewer: Review read-only candidate
    Reviewer-->>Runner: Findings
    alt Must fix or Should fix
      Runner->>Store: Record blocking findings and event
      Runner-->>Owner: Pause or request bounded correction
    else No blocking findings
      Runner->>Store: Atomically record outcome, evidence and event
      Runner->>Store: Reserve commit and record intent
      Runner->>Runner: Commit the reviewed tree on the task branch
      Runner->>Store: Record the observed commit
      Runner->>Checker: Run stage checks on the resulting HEAD
      Checker-->>Runner: Stage evidence
      alt Stage checks failed
        Runner-->>Owner: Pause for a decision
      else Stage checks passed
        Runner->>Reviewer: Request independent stage review
        Reviewer-->>Runner: Stage findings
        alt Blocking findings
          Runner-->>Owner: Pause for a decision
        else No blockers
          Runner->>Store: Record verification of the clean task HEAD
          Runner-->>Owner: Hand off the exact HEAD and receipt for acceptance
        end
      end
    end
  end
```

## Local package checks

Follow the [build and model preview](ai-runner.md#build-and-preview-models) and [package verification](ai-runner.md#verify-the-package) instructions. The [manifest](../ai-runner/package.json) defines the commands and direct dependencies. The [lockfile](../ai-runner/package-lock.json) records the resolved versions.

At initial selection on 2026-12-24, `typescript-eslint` 8.77.0 required TypeScript below 6.1.0, incompatible with the selected TypeScript 7.1.2. The package uses Oxlint and the Oxc parser and resolver for linting and executable boundary checks. The audit on that date reported no known advisories for the then-resolved graph. Follow the [package checks](../ai-runner/AGENTS.md#build-and-verification) for a fresh audit.

## Direct project tasks

The foreground [project workflow](../ai-runner/src/domain/project-flow.ts) controls planning, independent review, checks and one verified increment per step. A separate [project store](../ai-runner/src/infrastructure/config/project-state.ts) uses SQLite to retain the task, history and next action together. A writer lock covers effect admission through completion. Reads see the latest saved checkpoint. Every effect records its reservation first. A missing or ambiguous observation leaves the reservation pending for [owner inspection](runner-recovery.md#recover-a-project-task). Each direct task has a version 2 record. Version 1 retains its replacement queue and original recovery path.

The approval reference binds the original Git snapshot, launcher revision, model configuration digest, [role guidance](project-guidance.md), project and requirements, ordered exact paths and plan, resolved activity assignments and provenance, limits, check recipes and execution policy. The [operator helper](../skills/ai-runner/references/operations.md) uses the same transitions as the foreground CLI. An owner confirms the exact helper request in a trusted terminal. Effect admission revalidates the operation, project, store, generation, full reference and expected HEAD, or the creation base and proposed inputs, under the relevant lock. The helper passes typed argv to the trusted launcher. Worker sessions receive only the scoped check-request interface.

The native adapter gives an implementer or corrector an isolated copy with write permission for the approved files only. The runner verifies termination and inventories the full projection before staging the measured text. Governing guidance stays at the approved revision. The frozen data binds to the task, reference, step, attempt and expected parent. Git effects use the runner-owned linked worktree. Independent planners and reviewers receive bounded read-only Git context. The independent reviewer sees the exact proposed subject after any optional drafting. The final step gets cumulative review against the original request.

The [check adapter](../ai-runner/src/infrastructure/checks/project.ts) verifies the approved image and local daemon policy, starts each recipe against the frozen tree in offline Docker and confirms container removal. The separate suite container runs an approved Node literal under read-only permissions. It observes candidate bytes as data. The runner checks the command and probe exits and independently hashes the probe stdout. It binds that evidence to the exact candidate, recipe, inputs and attempt. The writer can request approved suite IDs. The runner resolves [review questions](project-tasks.md#resolve-review-questions) from saved observations and admits a fresh independent review of a supported rebuttal without staging another edit. The runner rechecks the tree and parent around the guarded ref update before handing back an exact verified HEAD. This evidence authorizes local project-task decisions. Registered delivery has its own receipt and recovery contracts.
