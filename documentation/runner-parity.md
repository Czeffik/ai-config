# Legacy runner parity fixtures

These synthetic observations preserve behavior of the Python/Docker runner at
`86a64f09254a415a2f90b835dcef5b4f2af6acbe`. They give the TypeScript delivery a
reviewable baseline for decisions that should remain compatible. They are not
production run data, evaluation measurements, or evidence that a new runtime
already has parity.

From the repository root, with Python 3, verify the checked-in fixtures offline:

```sh
python3 -B tests/runner-contract/verify.py
python3 -B tests/runner-contract/test_verify.py
python3 -B tests/runner-contract/test_capture_support.py
```

The first command validates fixture digests and canonical snapshot bytes, checks
rollback, and verifies that a deliberately altered result is rejected. The
second exercises comparisons including a missing observation and a changed exit
code. The third checks candidate selection and event ownership for two runs.
These commands do not start a runner or read a live run.

To regenerate observations for comparison, use a **clean, pinned legacy
checkout** and an empty directory outside both checkouts. The source must still
contain the legacy `ai-runner` launcher. For example, from this repository root:

```sh
python3 -B tests/runner-contract/replay.py --source /path/to/clean-legacy-checkout --output /tmp/runner-contract-observations
python3 -B tests/runner-contract/verify.py --actual /tmp/runner-contract-observations
```

Replace the source path and choose a new or empty output directory. Replay uses
synthetic Git repositories, a temporary home, fixed Git dates, a private SQLite
file and a Docker stub. It does not use a model, live credentials, or the legacy
Docker volume. It serializes two concurrent test inputs to make the observations
repeatable; the existing Docker workflow exercises the original concurrent
scenarios. Inspect a mismatch before deciding whether it is a regression. The
placeholder `<FIXTURE>` represents the disposable repository root,
`<UTC>` a clock reading, and `<OBJECT_n>` an opaque Git or
snapshot identifier; repeated identifiers retain the same placeholder within a
scenario. Exact snapshot reference compatibility is checked separately using
fixed canonical inputs, including Unicode, numeric-looking keys and numbers.

Each E scenario creates a synthetic primary repository, configures a fixture-only
Git identity, commits its README and adds an unrelated untracked file. Scenario
setup and actions also create or edit fixture files, stage changes and create
commits and linked worktrees directly through Git; some inspect or adjust the
disposable SQLite state to simulate interruptions. The interrupted-claim scenario also invokes the legacy `run.sh claim` adapter
directly before creating the worker worktree. These operations are not CLI
transcript entries. Their scripts are the pinned legacy
`tests/evals_runner/tests/functional/test_pipeline_e2e.py` and
`tests/runner-contract/capture_questions.py`. The transcript records the caller's `cwd` separately from
the selected run's integration worktree and its staged index. `candidate_tree`
is null when there is no selected existing integration worktree; an empty list
means an existing index has no entries. Each ordered event includes its run ID.

Capture used Python 3.9.6 and Apple Git 2.54.0; output from other versions may
need investigation. The manifest names fixture files, their digests, scenario coverage and permitted
synthetic effects. Workflow records retain command arguments, stdin, exit code,
stdout, stderr, ordered events, state and staged candidate trees, with file modes and base64-encoded bytes. The interrupted
write fixture exercises the legacy transaction with an in-memory database and a
failing event insert. Its rollback is an observed legacy result, not a claim
about the new store. The original E scenarios and historical evaluation rubrics
are unchanged.

The launcher now lives at `bin/ai-runner`; the historical root-level path is an
intentional difference. Workflow recovery detects this input change and directs
the operator to the original committed evaluation source. The approved delivery
also changes storage to private host-local SQLite and automation. Those differences require explicit tests
and must not be reported as parity regressions merely because legacy output or
storage differs. Legacy check and review strings are observations, not trusted
receipts for the new runner. Before implementing each later behavior, add its
first failing comparison or behavior test, state the intended difference where
applicable, and keep each committed increment green. Exact matching is appropriate
only for declared compatible output; this fixture set alone does not establish
security, correctness under concurrency, or complete new-runtime parity.

## Compatibility inputs and distribution rehearsal

The Python evaluator's [compatibility inventory](../tests/evals_runner/legacy_runtime/inventory.json) is version 1. Its source is `c85db90321b7f2ac17865d447c4e50f558ccaaa6`, after relocating the launcher. Each entry binds its original revision, path, SHA-256 and executable mode. The prepared workflow uses a subset with the legacy runtime layout. Its launcher, Python modules, model reference and legacy procedures come from this inventory. The original observation manifest still points to `86a64f09254a415a2f90b835dcef5b4f2af6acbe` for reproduction.

The [distribution component check](../ai-runner/tests/component/distribution/local.test.ts) copies the TypeScript sources and lockfile into a disposable checkout with spaces in its path. It runs `npm ci` and the local build from another working directory, previews both providers through the public launcher, and registers a disposable repository and saves and resumes a draft in private SQLite. It tests a symlinked launcher with spaces in the path, a missing build and missing Node. Its CLI search path excludes Python, Docker and both provider clients. The [installer regression](../tests/test_install.sh) also installs shared rules and standalone skills into a disposable home with a shell-tool-only search path.

Run the focused component after installing the locked development dependencies with Node 26.15.1:

```sh
npm --prefix ai-runner ci
(cd ai-runner && ./node_modules/.bin/vitest run tests/component/distribution --maxWorkers=1)
bash tests/test_install.sh
```

For an offline rehearsal, set `NPM_CONFIG_OFFLINE=true` and point `NPM_CONFIG_CACHE` to a disposable copy of a cache populated by the locked install. The rehearsal uses fixture data, leaves model sessions at zero and performs no owner acceptance.

The public launcher now uses the built TypeScript application. An explicit installer update reconciles only checkout-owned retired runtime links. The evaluator and replay retain their inventory. Old operational runs stay with the [original checkout and volume](runner-recovery.md#keep-legacy-runs-on-the-pinned-launcher).

## Stage F decision coverage

The historical F1a receipt from approved revision 3
(`c1d3df24dbbcba46c775528a9ce6952e8c82c0e1`) records independent review, 61
execution cases and 20 Docker workflow cases with one legacy database skip.
The corrected F8a receipt (`14c46fdedafd0636e289222a5d7a1fbc5f74a1af`) records
independent review, 262 unit cases and 40 contract cases on the integrated
domain tree. [Fixture manifest](../tests/runner-contract/manifest.json)

From the repository root with Node.js 26.15.1 and the locked package dependencies
installed, run:

```sh
npm --prefix ai-runner run test:unit
npm --prefix ai-runner run test:contracts
npm --prefix ai-runner run check
```

The F3c coverage gate runs 271 unit and 51 contract cases. Unit scenarios call
real domain decisions with synthetic observations, controlled time and in-memory
ports. The manual path invokes the ordinary operation with trusted authority
facts. The automatic path previews the same decision where available before
invoking that operation. Both reserve effects before using the shared effect
dispatcher, and both require the same current check, review and verification
evidence.

Contract replay binds each candidate and appended event to the run selected
by the command across all 204 workflow and question checkpoints. It also
checks the 39 successful legacy check, review, record, verify, ready and
accept commands against their recorded payloads and available subjects. The
new-domain comparisons use the captured evidence labels, reviewers and
receipt fields as claims of authority with synthetic current subjects where
the protocols differ. Separate vectors exercise the model previews, unknown
command, canonical snapshots and interrupted write. Legacy rules that have
changed are listed below.
[Runner design](runner-design.md#domain-operations)

| Decision or boundary | Executable evidence |
| --- | --- |
| Approved profile and exact plan, independent plan review, owner proof, unsupported revisions and plans, invalid graph, safe numeric snapshots, previewed model settings and new authorization after replan. | [Profile vectors](../ai-runner/tests/contracts/profile.test.ts), [plan lifecycle](../ai-runner/tests/unit/plans/lifecycle.test.ts), [atomic plan transition](../ai-runner/tests/unit/plans/transition.test.ts), [graph and snapshot decisions](../ai-runner/tests/unit/plans/decisions.test.ts), [model selection](../ai-runner/tests/unit/models/selection.test.ts). |
| A stops with a recorded question before C checks, receives independent review and integrates. Two fresh in-memory runtimes restore the question and C's verified receipt. Real plan authorization, preview, reservation and effect reconciliation retain the wait with no model starts or repeated ref update. A clarification releases A, then its receipt releases B. The ordinary flow records seven card model starts, three commits in C/A/B order, one stage reviewer and one exact HEAD awaiting the owner. The predecessor ledger also exercises both orders of stopped-claim recovery relative to C's commit. | [Composed ordinary delivery](../ai-runner/tests/unit/scenarios/ordinary-delivery.test.ts), [delivery ledger](../ai-runner/tests/unit/delivery/ledger.test.ts), [stopped blocker recovery](../ai-runner/tests/unit/delivery/blocker-recovery.test.ts). |
| A requirement change invalidates approval, retains history and pauses unresolved effects. Remaining work starts after the owner approves a new baseline, with the old receipts retained in history. Stale generations, foreign answers, unsafe claims and fake notification replay cannot resolve the current question. | [Replan and approved baseline](../ai-runner/tests/unit/delivery/replan-resume.test.ts), [delivery authorization](../ai-runner/tests/unit/delivery/authorization.test.ts), [claim](../ai-runner/tests/unit/delivery/claim.test.ts), [question](../ai-runner/tests/unit/delivery/questions.test.ts), [bounded fake notifications and recovery](../ai-runner/tests/unit/delivery/notifications.test.ts). |
| Two runs in one repository keep worktrees, plan references, role attempts, events and deliveries isolated. One atomic outcome contains disposition, evidence and its event. Write interruption, duplicate results and lost wakeups preserve single starts and replay from the committed outbox. Slow usage leaves other consumers and the other run available. | [Two-run coordination](../ai-runner/tests/unit/scenarios/coordination.test.ts), [usage and acknowledgment](../ai-runner/tests/unit/coordination/delivery.test.ts), [worktree scopes](../ai-runner/tests/unit/coordination/worktrees.test.ts). |
| An expired subscriber read lease can be reassigned. A former supervisor's effect action fails, and the current owner can reconcile an independently observed effect after explicit authorization. A new lease alone grants no replay. Known cancellation, separately observed settings, unknown settings and uncertain effects have distinct outcomes. | [Two-run coordination](../ai-runner/tests/unit/scenarios/coordination.test.ts), [role effects and results](../ai-runner/tests/unit/coordination/roles.test.ts), [effect reconciliation](../ai-runner/tests/unit/coordination/effects.test.ts). |
| A checker requires the exact stopped worker and approved subject and recipe. Running or uncertain workers, foreign claims, forged passes and wrong recipe, attempt or candidate fail. Only a durable shared start permits an independent result. Exact replay records it once. Uncertain effects fence replacement, and an exact absence can retire an unstarted reservation without producing a receipt. | [Ordinary route scenarios](../ai-runner/tests/unit/scenarios/evidence-gates.test.ts), [ordinary checker decisions and effect custody](../ai-runner/tests/unit/coordination/ordinary-checks.test.ts), [independent assertion classifier](../ai-runner/tests/unit/check.test.ts). |
| Both routes reject a name-only review, unsafe tool settings and changed or out-of-scope candidate state. A read-only independent assignment and current subject can produce review evidence. Git scope inspection yields a proposed update. The authoritative ordinary commit decision also requires the recorded checker and reviewer evidence before it yields a reservation. One exact clean direct child reconciles once. Cleanup requires the exact incorporation proof and stopped, clean worktree. | [Ordinary review, commit, recovery and cleanup](../ai-runner/tests/unit/scenarios/evidence-gates.test.ts), [competing ref and checker effects](../ai-runner/tests/unit/coordination/ordinary-delivery.test.ts), [evidence context](../ai-runner/tests/contracts/evidence.test.ts). |
| Must fix and Should fix block. Nice to have is advisory. Bounded correction carries the original finding or failed check forward and needs fresh checks and independent review. An unresolved dispute or blocking stage review pauses. | [F7a review and correction contract](../ai-runner/tests/unit/review/contract.test.ts), [F3b review result](../ai-runner/tests/unit/delivery/review-result.test.ts), [correction ledger](../ai-runner/tests/unit/delivery/correction-ledger.test.ts), [durable ordinary failure as a correction trigger](../ai-runner/tests/unit/coordination/ordinary-delivery.test.ts). |
| With sync disabled, both routes record a mandatory stage check failure as an owner pause. One current decision tied to the exact failure permits one replacement attempt. Fresh passes and independent review support verification of the full chain and exact clean task HEAD. A newer verification at the same HEAD supersedes the earlier one. Old handoff commands, invented attestations and even an authenticated acceptance tied to the retained earlier verification fail. Readiness leaves the owner decision open. | [Ordinary stage retry, verification and handoff](../ai-runner/tests/unit/scenarios/evidence-gates.test.ts), [complete recipe coverage and repeated stage failure](../ai-runner/tests/unit/coordination/ordinary-checks.test.ts). |
| Session, correction, notification, conflict and budget limits fence new effects. Known spend at the exact limit and unknown spend pause. Process and consumer counts and timeout and output limits are profile inputs. Enforcement of actual process counts, deadlines and output sizes requires the runtime ports. | [Reservation checks](../ai-runner/tests/unit/delivery/reservation.test.ts), [correction budget](../ai-runner/tests/unit/delivery/authorization.test.ts), [notification limits](../ai-runner/tests/unit/delivery/notifications.test.ts), [conflict limit](../ai-runner/tests/unit/conflicts/sync.test.ts), [decimal budget](../ai-runner/tests/unit/delivery/limits.test.ts), [profile vectors](../ai-runner/tests/contracts/profile.test.ts). |
| Target movement invalidates prior evidence. True conflicts carry the base, both parents, scope, task intent, hunks and target history. Ambiguity pauses. An independently observed absence and authorized replacement can permit fresh work, which repeats checks and review. A two-parent intent targets only the task ref and requires fresh final verification. The sync-specific failed stage check is retained and requires an authorized retry. The ordinary card chain retains the approved target pin across successive commits. | [Sync decisions](../ai-runner/tests/unit/conflicts/sync.test.ts), [full sync and recovery decisions](../ai-runner/tests/unit/conflicts/sync-workflow.test.ts), [stage check index](../ai-runner/tests/unit/conflicts/checks.test.ts), [target continuity](../ai-runner/tests/unit/coordination/target-continuity.test.ts). |
| A linked USD 2 planning observation and USD 3 execution receipt total USD 5. Missing actors or observations leave the relevant totals unknown. Exact replay deduplicates, and wrong-plan, conflicting-amount and cross-run receipt reuse fail. Usage confers no authority. The accounting suite covers segment, role, card, task and comparison totals, observed time and context, failure and review outcomes, historical estimates and evidence for prevented failures. | [Linked usage and authorization](../ai-runner/tests/unit/scenarios/usage-evidence.test.ts), [accounting](../ai-runner/tests/unit/usage/accounting.test.ts), [accounting bounds](../ai-runner/tests/unit/usage/bounds.test.ts), [review benefit evidence](../ai-runner/tests/unit/review/contract.test.ts). |

### Legacy case cross-check

The [contract replay](../ai-runner/tests/contracts/legacy-replay.test.ts) accounts
for each manifest scenario. It compares the selected run with captured candidate
and appended event ownership. Three intentional direct edits to verification
and handoff events are checked as in-place changes. A direct legacy claim
preceding one `resume` is checked as an explicit addition. The domain tests
below exercise the current rules for the equivalent operations.

| Pinned scenario | Retained behavior and intentional protocol changes |
| --- | --- |
| `models-openai`, `models-anthropic`, `unknown-command` | Both provider previews match the captured role, model, effort and provenance fields represented by F. The unknown command exited 2 with no writes in E. The v2 CLI also exits 2 and leaves state untouched for an unknown command. A preview grants no live authority. [Model decisions](../ai-runner/tests/unit/models/selection.test.ts). |
| `single-unicode-numbers`, `multi-unicode-numbers` | Captured canonical bytes retain their references. The v1 comparison accepts the safe-integer subset, preserves lexical key ordering and Unicode, and rejects fractional or exponent notation, negative zero and unsafe integers. New plan references bind the profile, run, repository, revision and Git head under v2. [Snapshot comparison](../ai-runner/tests/unit/plans/decisions.test.ts), [plan lifecycle](../ai-runner/tests/unit/plans/lifecycle.test.ts). |
| `question-generations` | A fake notification retry keeps the original generation. Answering it allows another question with the same ID and a new generation. The old answer cannot close the new question. A requirement change invalidates the plan. [Question replay](../ai-runner/tests/contracts/legacy-replay.test.ts), [fake notification drains](../ai-runner/tests/unit/delivery/notifications.test.ts), [replanning](../ai-runner/tests/unit/delivery/replan-resume.test.ts). |
| `snapshot-event-insert-interrupted` | A failed event insert leaves the prior plan revision and events intact. The equivalent F port receives one atomic plan-and-event intent, and a retried failed role write retains one outcome and its evidence. [Plan replay](../ai-runner/tests/contracts/legacy-replay.test.ts), [role replay](../ai-runner/tests/unit/scenarios/coordination.test.ts). |
| `test_resume_approved_checkpoint_and_reject_invalid_dispatch` | Stale or unapproved execution lacks authority. Plain `resume` is observational. Live resume requires the approved reference, independent authority and reconciliation. The original CLI's exit statuses are historical. [Plan authorization](../ai-runner/tests/unit/plans/lifecycle.test.ts), [explicit domain resume](../ai-runner/tests/unit/scenarios/coordination.test.ts). |
| `test_multi_card_claims_are_atomic_and_interrupted_creation_is_recoverable` | An ancestor blocks dispatch and a duplicate claim fails. F serializes live work within one run. A second run can work independently. [Reservation race](../ai-runner/tests/unit/delivery/authorization.test.ts), [two-run work and recovery](../ai-runner/tests/unit/scenarios/coordination.test.ts). |
| `test_each_parallel_claim_requires_fresh_check_and_own_review` | Card A's check or review cannot authorize C. F requires exact subject, scope, attempt and receipt provenance. F serializes live work by run, uses fresh stage check and independent stage review and requires separate owner acceptance. [Card and stage evidence](../ai-runner/tests/unit/scenarios/evidence-gates.test.ts), [review reservations](../ai-runner/tests/unit/delivery/scheduling.test.ts). |
| `test_correction_respects_ancestor_blocks_and_declared_conflicts` | Dependencies and declared edit conflicts constrain work. The bounded F correction flow applies before a card commit, and correction of a recorded card pauses for an owner decision. [Correction selection](../ai-runner/tests/unit/delivery/action.test.ts), [correction ledger](../ai-runner/tests/unit/delivery/correction-ledger.test.ts). |
| `test_conflicting_worker_can_restart_after_recorded_card` | Stale work and uncertain cleanup preserve the view and await recovery. Fresh attempts require exact generation and predecessor evidence. F keeps receipts immutable and revalidates the current chain. [Scheduling](../ai-runner/tests/unit/delivery/scheduling.test.ts), [worktree custody](../ai-runner/tests/unit/coordination/worktrees.test.ts), [replan and historical receipts](../ai-runner/tests/unit/delivery/replan-resume.test.ts). |
| `test_restart_preserves_unregistered_worktree_while_independent_card_completes` | Pending worktree custody survives interruption. F fences same-run independent dispatch while the prior effect is uncertain. A verified stopped blocker allows C to finish, and a different run can continue. [Stopped claim ledger](../ai-runner/tests/unit/delivery/ledger.test.ts), [worktree custody](../ai-runner/tests/unit/coordination/worktrees.test.ts), [two-run coordination](../ai-runner/tests/unit/scenarios/coordination.test.ts). |
| `test_interrupted_claim_remains_visible_and_can_be_registered` | A pending claim can be recovered only against the exact run, attempt, path, head and generation. Uncertain effects and missing custody preserve the workspace. [Claim registration](../ai-runner/tests/unit/delivery/claim.test.ts), [effect and worktree recovery](../ai-runner/tests/unit/coordination/effects.test.ts). |
| `test_isolated_runs_complete_review_correction_and_acceptance` | Runs share a repository while retaining separate work, evidence and events. Corrections, stage review and acceptance require their own trusted evidence. External changes and free-text claims cannot mint receipts. [Isolation](../ai-runner/tests/unit/scenarios/coordination.test.ts), [correction ledger](../ai-runner/tests/unit/delivery/correction-ledger.test.ts), [handoff](../ai-runner/tests/unit/scenarios/evidence-gates.test.ts). |

### Adapter verification

The domain scenarios above exercise agreed decisions with supplied facts. The
[CLI adapter tests](../ai-runner/tests/integration/cli/local.test.ts) exercise
the production SQLite and Git boundaries. The
[delivery component tests](../ai-runner/tests/component/delivery/refund.test.ts)
exercise foreground and single-step delivery, verification and reporting with
synthetic roles. Continue legacy runs with their pinned launcher and volume.

## Operate the current CLI

Use the [local guide](ai-runner.md#try-a-disposable-draft) for a disposable TypeScript draft. The [manual command matrix](ai-runner.md#manual-command-matrix) lists current authority requirements and legacy differences. Recovery is documented in the [operator guide](runner-recovery.md).
