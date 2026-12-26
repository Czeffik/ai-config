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

The [distribution component check](../ai-runner/tests/component/distribution/local.test.ts) copies the TypeScript sources and lockfile into a disposable checkout with spaces in its path. It runs `npm ci` and the local build from another working directory, previews both providers using the compiled entry, and registers a disposable repository and saves and resumes a draft in private SQLite. Its CLI search path has Node and shell utilities and its legacy Docker socket is absent. The [installer regression](../tests/test_install.sh) also installs shared rules and standalone skills into a disposable home with a shell-tool-only search path.

Run the focused component after installing the locked development dependencies with Node 26.15.1:

```sh
npm --prefix ai-runner ci
(cd ai-runner && ./node_modules/.bin/vitest run tests/component/distribution --maxWorkers=1)
bash tests/test_install.sh
```

For an offline rehearsal, set `NPM_CONFIG_OFFLINE=true` and point `NPM_CONFIG_CACHE` to a disposable copy of a cache populated by the locked install. The rehearsal uses fixture data, leaves model sessions at zero and performs no owner acceptance.

The production `bin/ai-runner` entry and installed legacy delivery skill still use the legacy runtime here. The final switch pairs the new launcher with updated skill procedures, removes the production Python interpreter dependencies and reconciles checkout-owned installed runtime links on explicit update. The historical evaluator and replay retain their inventory and old runs stay with their original checkout and volume.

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
local CLI integration exercises production SQLite and Git for the manual subset
below. Foreground scheduling, live role isolation, verification and reporting
composition require their own adapter verification. Continue existing runs in
the pinned legacy runner and store.

## Try the TypeScript CLI locally

Use Node.js 26.15.1 and the locked package dependencies. From the repository
root, build and run the package-local entry directly. The commands below use
Git and Node.js. They need no installed runner, Python, Docker, provider
credentials or SDK process.

```sh
npm --prefix ai-runner ci
npm --prefix ai-runner run build
node ai-runner/dist/infrastructure/config/main.js --help
node ai-runner/dist/infrastructure/config/main.js models deliver-task --provider openai
node ai-runner/dist/infrastructure/config/main.js models deliver-task --provider anthropic
```

The model previews include the configured model, effort and selection sources.
An unresolved session model in the Anthropic preview is expected. Use `--json`
for the same preview as structured output.

From the same directory, create a disposable Git repository and a separate
private SQLite store. Save the supplied sample as a draft and inspect the same
reference from fresh CLI processes.

```sh
runner_entry="$PWD/ai-runner/dist/infrastructure/config/main.js"
runner_scratch=$(mktemp -d "${TMPDIR:-/tmp}/ai-runner-v2.XXXXXXXX")
runner_scratch=$(cd "$runner_scratch" && pwd -P)
runner_project="$runner_scratch/project"
mkdir -m 700 "$runner_scratch/home" "$runner_project"

runner() {
  HOME="$runner_scratch/home" node "$runner_entry" --home "$runner_scratch/home/store-v2" "$@"
}
runner_git() {
  HOME="$runner_scratch/home" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null \
    git -C "$runner_project" -c core.hooksPath=/dev/null "$@"
}

runner_git init --initial-branch=main
printf 'Disposable runner example\n' > "$runner_project/README.md"
runner_git add README.md
runner_git -c user.name='Runner Example' -c user.email=runner@example.test commit -m 'Initial fixture'
runner_operator=$(runner identity)
runner_head=$(runner_git rev-parse HEAD)

node --input-type=module - "$runner_project" "$runner_operator" "$runner_head" <<'JS' > "$runner_scratch/plan.json"
import { readFileSync } from 'node:fs';
const [repository, operator, head] = process.argv.slice(2);
const plan = JSON.parse(readFileSync('ai-runner/tests/fixtures/cli/local-plan.json', 'utf8'));
Object.assign(plan.profile.target, { repository, mainTip: head });
plan.profile.identity.operator = operator;
plan.plan.author = operator;
process.stdout.write(JSON.stringify(plan));
JS

runner start example --repo "$runner_project" --authorize
runner save-plan example --authorize < "$runner_scratch/plan.json"
runner --json status example
runner plan example inspect-draft
runner execute example --preview
runner resume example
```

Expect revision 1 in `draft` status, a `sha256:` plan reference, zero model
sessions and an observational resume. `start` writes the initial planning
record. `save-plan` writes the draft and its event. The sample uses zero budget,
paused consumers and placeholder checker identities, so it is for planning
inspection. The Git fixture has one initial commit on `main` and no task or
worker branch. Keep using the explicit store path when reopening the example.

`backup --to ABSOLUTE_NEW_DIRECTORY --authorize` uses SQLite's snapshot API.
Inspect the copy with `--home ABSOLUTE_NEW_DIRECTORY status ID`. Inspect and
stop writers before using a backup for recovery. The original store, its WAL
and the backup are separate. A missing store on a read, unknown run, mismatched
owner, or unsupported database schema does not select old data. The default
new-store namespace is `~/.ai-runner-v2`; `--home` selects a distinct directory.
An authorized `start` creates the store only at a fresh home. An existing
home must identify a compatible private runner database and schema. Read
commands open SQLite in read-only mode and see committed WAL data. SQLite may
create or update WAL coordination sidecars while validating a SQLite file with
matching runner header markers. Read-only validation preserves database contents
and schema even if the remaining schema checks fail.

The local store and Git checkout must be disjoint. The Git adapter checks a
canonical primary, local SHA-1 checkout with a `main` ref before plan approval.

## TypeScript command parity

The plan JSON input wraps a version-1 `profile` and `plan`. A v2 plan reference
binds the plan's revision, repository, baseline Git object and the complete
profile, including policy and runtime versions, target tip, role settings,
checks, consumers and limits. Read `identity` for the calling local account's
`uid:` principal and use it in the profile. A mutable local command requires
that principal to match the run owner and requires explicit `--authorize`.
Keep the private store accessible only to the trusted local account and out of
any role environment. Mutations use exclusive, short-lived manual ownership.
A live or unknown supervisor prevents a second CLI writer.

| Legacy operation | TypeScript CLI v2 behavior |
| --- | --- |
| `models`, `list`, `status`, `resume`, `compare`, `plan` | Read model settings or recorded state. Model preview works with both providers and retains the pinned JSON provenance fields. Plain `resume` never starts or acquires a supervisor. `plan ID CARD` uses an exact card ID. `compare` requires two distinct runs. |
| `start`, `init` | `start ID --repo PATH --authorize` records a planning baseline in the new store. The brief is supplied as the goal in the subsequent plan. The legacy `start ID BRIEF` and `init ID BRIEF` syntaxes apply only to v1. Task and worker worktrees are deferred until the live runtime can own their effects. |
| `save-plan`, `plan-review`, `approve`, `replan` | Save JSON on stdin. `plan-review ID --ref REF --receipt RECEIPT --authorize` consumes a matching, independently issued passing plan-review receipt already in the store. `approve ID --ref REF --authorize` records the account owner's decision against that exact review and checks the Git baseline. `replan ID --ref REF --reason TEXT --authorize` invalidates the plan with history. A successor draft requires the invalidated reference and independent approval again. After incorporation, planning observes the exact retained owned task checkout, delivery chain and proposed main pin. The old reviewer/evidence and user-evidence positional forms apply only to v1. The F3e integration test sets up an independent receipt through the trusted SQLite port in a disposable store. The operator CLI has no receipt issuance command. |
| `ask`, `decide`, `resolve-question` | `ask` requires a question ID, consequence and recommendation. `decide` and `resolve-question` require the exact question ID, generation and `clarification` or `requirement-change` kind. When there is a plan these operations also require its exact reference. `resolve-question` consumes an existing execution question. A requirement change reopens planning subject to unsettled effect fences. The v1 text-only forms are refused. |
| `assign`, `worker`, `register-claim`, `release-claim` | `assign ID [CARD] --ref REF --preview` prepares the eligible assignment from the approved plan, durable schedule, observed Git baseline and budget. It reserves no attempt and creates no worktree. The legacy worker names, paths and free-text claims cannot supply ownership. The original worker and claim commands apply only to v1; live assignment and custody effects are pending F8c. |
| `report-question`, `retry-question`, `block`, `unblock`, `fix` | v1-only question injection, fake delivery and text block syntax are refused. Existing execution questions can be read and answered by generation. Live execution questions and correction initiated from trusted evidence are pending F8c. |
| `check`, `review`, `record`, `verify`, `ready`, `accept` | Legacy evidence strings, self-reviews and unsolicited Git updates never grant a receipt or acceptance even with a stopped supervisor. Valid requests to initiate new verification, review and incorporation, and the final handoff and acceptance paths, are pending F8c. |
| Legacy `--codex` | Refused by the v2 entry. [`bin/ai-runner`](../bin/ai-runner) remains the legacy launcher. |
| `execute` | `execute ID --preview` can inspect a draft and preview the next step on an approved baseline. A task may have an unused ref or an exact registered, clean checkout before its first commit. A successor uses the independently verified predecessor chain, current linked checkout custody and the successor's main pin. This covers checkout custody renewed to the successor by the trusted runtime. `--live` and `--resume --live` require exact reference and explicit owner authorization. Both return `pending-f8c` after admission. |
| `evidence`, `reconcile`, `backup`, `report`, `export`, `import-usage` | Inspect an exact event or attached plan-review receipt. Inspect an interrupted effect before authorizing its live observation digest. Reconcile a verified stopped local CLI writer with no outstanding effects or recover a previously and independently observed ordinary commit against its exact durable intent, checkout custody, clean Git object, single parent and checker and reviewer receipts. Inspection and recovery do not perform Git effects. Report shows the local checkpoint and stored execution spend. Team totals remain unknown until reporting observations are available. Private export and usage import remain pending F8c. |

For recovery, begin with `reconcile ID --ref REF --inspect`. To inspect a
specific effect add `--effect EFFECT`. Use `supervisor` for the local CLI writer.
Before the first saved plan, inspect with `reconcile ID --effect supervisor
--inspect`. When inspection returns an observation, submit the same run and
effect with `--observation DIGEST --authorize`, including `--ref REF` once the
run has a plan. For an independently observed commit, the digest includes the
exact prior writer custody. A stopped local writer can be replaced during that
commit recovery. If custody changes, inspect the effect again and authorize its
new digest. A live or unknown writer, unrelated unresolved effect, changed Git
observation or missing pre-commit authority preserves the existing state for
further inspection. An interruption before
independent observation of a Git effect remains pending F8c.

The CLI exits 2 for invalid syntax or incompatible v1-only commands and 1 for a
refused or failed operation. Diagnostics identify the action needed, including
missing IDs, owner authorization, incompatible storage, Git state, untrusted
evidence and unresolved recovery.

[CLI contract tests](../ai-runner/tests/contracts/cli.test.ts) compare the pinned
model output and invocation rules. [Local CLI integration
cases](../ai-runner/tests/integration/cli/local.test.ts) use compiled Node.js
entry processes, real disposable SQLite and Git, an empty executable search path
and deliberately synthetic trusted predecessor receipts. They cover approval,
assignment preview, generations, backup, restart, exact interrupted commit
recovery and refusal while active or stopped. The [initial checkout case](../ai-runner/tests/integration/cli/initial-checkout.test.ts)
resolves a recorded execution question against a registered task checkout before
any commit receipt exists. The successful cases requiring
new checker, code-review, incorporation, stage handoff and acceptance effects
remain pending F8c.
