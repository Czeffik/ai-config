# Local runner design

The optional TypeScript application coordinates approved local deliveries. The [operator guide](ai-runner.md) covers the public launcher, profile setup and workflows. Existing legacy runs keep their original checkout, worktrees and storage. The rules installer publishes procedures and leaves the application build to the owner.

## Profile and CLI

An approved plan binds a versioned profile, its exact target and runtime and policy identities. It must include implementer and independent reviewer provider, client, model and effort settings, identity, allowed paths, checker digest and image ID, exact argv and mandatory assertions for each card and stage, and explicit limits for sessions, corrections, notifications, conflicts, timeouts, outputs, process counts and budget. Each card declares allowed file patterns that must exactly appear in the profile allowlist; the trusted adapter also checks resolved paths and symlinks before effects. The initial pattern syntax accepts relative paths and `*`, not arbitrary glob constructs. Candidate preparation, usage, review and worktree consumers each have an approved process count; zero pauses a consumer and their sum must fit the approved process limit. A changed input requires a new plan reference and human approval. Unsupported versions, secrets, unknown checks and free-text command execution are rejected. Each approved check has a unique recipe ID and explicit card or stage scope, even when assertions match. Check IDs denote fixed recipes, not executable text supplied by a model. `npm-test` is the initial synthetic recipe: argv `["npm", "test"]`, `exit-zero` and an independently observed file SHA-256 assertion. That example does not establish that an arbitrary test suite proves a business outcome. A checker must independently observe the exit and candidate; printing a pass is not a receipt.

The [manual command matrix](ai-runner.md#manual-command-matrix) lists current authority requirements and legacy differences. Manual and foreground operations use the same validation, ownership, approval and evidence rules while active, stopped or recovering. Preview identifies the selected plan and runtime without launching a model. Live execution requires the exact approved reference, trusted runtime and explicit authorization.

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

A check receipt identifies the run, approved plan, card or stage and card ID when applicable, unique recipe ID, attempt, candidate tree or HEAD, checker digest, image ID, exact argv, required assertions, observed execution and result. The trusted consumer must select the recipe from the approved profile and compare run, plan, scope, card, recipe ID, name, argv and assertions, as well as candidate, checker and image identities, before relying on a receipt. The expected context includes the exact attempt, candidate, checker digest and image ID. A matching failed observation is evidence of failure and never authorizes a pass. Identical assertions do not make card and stage evidence interchangeable. The application creates it from trusted independent observation. A printed pass, a free-text legacy `check` or an external Git change cannot create one. Failure requires correction and fresh checks; a stage failure pauses for the owner. Synthetic schema acceptance is not evidence that Docker checking has been implemented.

## Git ownership

A card can yield one verified direct-child local commit after fresh checks and independent review. Commit intent and exact object and parent identity are durable before the effect; recovery accepts an interrupted commit only when it matches that intent. Never push, merge to main, rebase user branches or remove unrelated files. If explicitly approved, task-side synchronization merges the pinned local main tip into the task branch as a separate two-parent operation; true conflicts go through the [conflict procedure](../skills/resolve-conflict/SKILL.md) with the approved implementer settings and base, task HEAD, pinned main tip, approved scope, task intent, conflicting hunks and relevant target history; checks and independent review repeat. Stale input or ambiguous effects pause for the owner.

## Review

Both Must fix and Should fix block commit and handoff; Nice to have is advisory. Bounded automatic card correction consumes a correction allowance and requires fresh check and independent review receipts. Disputed material findings and exhausted limits pause for the owner. Stage review is independent, and human acceptance is separate from readiness.

## Usage

The installed `@openai/codex-sdk` 0.180.0 `dist/index.d.ts` lines 195–230 expose token usage on `turn.completed`; `turn.failed` carries an error without usage. These event shapes do not report observed model or effort, context size, price, or failed-turn usage. Treat those observations as unknown unless independently sourced; requested settings are not observed settings. The package README states that threads persist in `~/.codex/sessions`, and `dist/index.js` lines 198–203 show inherited process environment by default. The Codex adapter supplies an explicit minimal environment and isolated HOME. The trusted runtime verifies containment and release of scoped credentials. Synthetic fixtures use no live credentials.

Private observations bind version, run, planning revision, plan, attempt, session, segment, role, source, ordered UTC time window, observation time, and exact decimal USD string or unknown. External planning and plan-review sessions bind to the exact plan; execution binds to runner receipts. Imports are idempotent and do not authorize work. A separately observed USD 2 planner and USD 3 execution total USD 5, with USD 2 planning and USD 3 execution; missing planning observation leaves the all-in total unknown. Distinguish estimates from charges and link claimed prevented failures to verified evidence. Export remains private.

## Recovery

On explicit restart, reconcile durable reservations, attempts, questions, limits and effects before any launch. Show unresolved questions again. A clarification releases affected work; a requirement change reopens planning. Preserve uncertain work and request an owner decision rather than delete or repeat an effect. Independent unblocked work may proceed. Final handoff names the exact verified HEAD and waits for human acceptance.

## Views

The single-machine design uses private host-local SQLite and local processes, avoiding a shared service at the cost of host-local availability and operator-managed backup. It does not write the legacy Docker volume.

```mermaid
C4Context
  Person(owner, "Owner")
  System(runner, "Local TypeScript runner", "Coordinates approved work")
  System_Ext(model, "Model provider", "Explicit live roles")
  System_Ext(git, "Local Git repository", "Owned worktrees")
  Rel(owner, runner, "Approves, operates and accepts")
  Rel(runner, model, "Starts reserved role attempts")
  Rel(runner, git, "Checks and records exact candidates")
```

The container view is scoped to one host. Separate supervisor processes use separate run ownership while a private store coordinates durable state. The offline checker is disposable and receives a candidate copy.

```mermaid
flowchart LR
  owner[Owner] --> cli[Local CLI and supervisor]
  cli --> store[(Private SQLite)]
  cli --> git[Git worktrees]
  cli --> roles[Isolated role processes]
  cli --> checker[Disposable offline checker]
  roles --> provider[Model provider]
  checker --> evidence[Check evidence]
  evidence --> cli
```

The component view shows the intended dependency direction. Adapters implement domain ports; interfaces invoke domain commands. Infrastructure controls effects and never gives role processes direct runner state ownership.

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

```mermaid
sequenceDiagram
  actor Owner
  participant Runner
  participant Store as Local SQLite
  participant Worker
  participant Checker as Offline checker
  participant Reviewer
  participant Consumer
  Owner->>Runner: Approve exact plan
  Owner->>Runner: Explicitly start approved run
  Runner->>Store: Reserve implementation attempt
  Runner->>Worker: Start isolated implementation
  Worker-->>Runner: Exit and candidate
  Runner->>Checker: Check exact candidate copy
  Checker-->>Runner: Independently observed result
  alt Check failed
    Runner->>Store: Record failed result and event
    Runner-->>Owner: Pause stage or request card correction
  else Check passed
    Runner->>Store: Reserve independent review attempt
    Runner->>Reviewer: Review read-only candidate
    Reviewer-->>Runner: Findings
    alt Must fix or Should fix
      Runner->>Store: Record blocking findings and event
      Runner-->>Owner: Pause or request bounded correction
    else No blocking findings
      Runner->>Store: Atomically record outcome, evidence and event
      Store-->>Consumer: Deliver event at least once
      Consumer->>Store: Record delivery or acknowledge
      Runner->>Store: Record commit intent and verified local commit
      Runner->>Checker: Verify exact resulting revision
      Checker-->>Runner: Verification evidence
      Runner-->>Owner: Hand off verified revision for decision
    end
  end
```

These views describe the target, not a deployed implementation. All four diagrams rendered to SVG using Mermaid 11.17.2 in local headless Chrome; the target Markdown renderer remains unverified.

## Local package checks

From the repository root, Node.js 26.15.1 and npm are required. The package is independent of the installer.

```sh
npm --prefix ai-runner ci
npm --prefix ai-runner audit --audit-level=low
npm --prefix ai-runner run build
npm --prefix ai-runner run check
```

Use these same commands in CI with the pinned Node patch. The check runs strict type checking, lint, formatting, dependency boundaries and the defined offline unit and contract tests. `test:integration`, `test:component` and `test:docker` are separate suite entry points; empty suites do not demonstrate those capabilities. On 2026-12-24, the [Node.js release information](https://nodejs.org/en/about/previous-releases) identified 26 as stable and 27 as alpha; the [Node.js download](https://nodejs.org/en/download/) and npm registry identified 26.15.1 as the latest stable patch. Queries of the [npm registry](https://registry.npmjs.org/) `latest` metadata selected these direct versions: `@openai/codex-sdk` 0.180.0, `@opentelemetry/api` 1.10.0, `pino` 10.4.0, `zod` 4.6.7, `@types/node` 26.6.12, `dependency-cruiser` 18.9.1, `prettier` 3.10.3, `typescript` 7.1.2, `vitest` 5.1.2, `oxlint` 1.99.0, `oxc-parser` 0.164.0 and `oxc-resolver` 11.25.1. Declared direct Node engines allow 26.15.1 or are absent; `npm ls --all` found no peer errors. Latest `typescript-eslint` 8.77.0 requires TypeScript `>=4.8.4 <6.1.0`, so it cannot resolve alongside TypeScript 7.1.2. Oxlint provides local linting, and Oxc parser and resolver retain executable negative boundary fixtures. The npm audit covered the resolved direct and transitive lockfile graph and reported zero known advisories. This does not exclude undiscovered vulnerabilities. Run `test:contracts` directly for the schema examples. No command above launches a model.
