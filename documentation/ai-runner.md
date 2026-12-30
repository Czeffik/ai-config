# Use the local ai-runner

The optional TypeScript CLI runs from a local checkout, independently of the [shared skills installer](installation.md). Choose a workflow before starting. Its commands, approvals and recovery steps apply only to that workflow.

| Goal | Start here | Verification and result |
| --- | --- | --- |
| Change a trusted Git project | [`task preview --recipe`, then `task plan` or `task run`](project-tasks.md) | Codex edits approved files in a disposable copy. The runner checks them in offline Docker and records independently reviewed commits on a local branch. For interrupted tasks, see [inspection and recovery](project-tasks.md#inspection-and-recovery). |
| Track delivery with trusted receipts | [Disposable draft](#try-a-disposable-draft) or [offline rehearsal](#rehearse-a-delivery-offline) | A new installation can inspect drafts. Live work needs [an external review issuer and a trusted runtime](#prepare-for-live-delivery). The owner decides whether to accept the verified HEAD. |

Before upgrading, preserve [registered TypeScript deliveries](runner-recovery.md#preserve-a-registered-typescript-delivery) and [Python runs](runner-recovery.md#keep-legacy-runs-on-the-pinned-launcher) with their own launchers. For a stopped in-place experiment or Java branch, preserve the original installation and follow [Java inspection and recovery](runner-recovery.md#inspect-a-stopped-java-experiment).

## Build and preview models

Use Node **26.15.1**, pinned in [`ai-runner/.nvmrc`](../ai-runner/.nvmrc). With nvm, run the following from the ai-config checkout root. Install that Node patch separately if your version manager has yet to provide it.

```sh
nvm use "$(cat ai-runner/.nvmrc)"
npm --prefix ai-runner ci
npm --prefix ai-runner run build
bin/ai-runner --help
bin/ai-runner --json models deliver-task --provider openai
bin/ai-runner --json models deliver-task --provider anthropic
```

The preview shows configured assignments, effort and selection sources for both providers. It starts zero sessions and needs Node only after the locked build. Use the launcher by absolute path from another working directory. To use `ai-runner` by name in your current shell, run `export PATH="$PWD/bin:$PATH"` from the checkout root and check `command -v ai-runner`. Use the explicit original launcher path for legacy runs. See [the legacy rollback route](runner-recovery.md#keep-legacy-runs-on-the-pinned-launcher).

## Use the installed operator skill

Install the explicit [$ai-runner skill](../skills/ai-runner/SKILL.md) with `bash install.sh skill ai-runner --apply` from the source checkout. The installer publishes the skill and reference links for Codex and Claude Code. The [build](#build-and-preview-models) records the current Node executable, helper, launcher, compiled files and runtime dependencies. Rebuild with the pinned Node patch after moving or changing those inputs. Keep the build under the operator's control and separate from the target Git checkout and private task store.

Use the [task helper](../bin/ai-runner-task) with one [typed request](../skills/ai-runner/references/operations.md). Start with `help` or an offline `preview` of the selected project. Inspection produces a structured result. An effect returns the exact operation and targets for the owner to confirm in a separate trusted terminal. Keep the project, store, generation, full reference and expected HEAD from the request. If those bindings change, inspect again before deciding. Preserve any pending reservation and inspect its report.

## Rehearse a delivery offline

Run [the demonstration](../bin/ai-runner-demo) from a trusted ai-config checkout to see how a failed check leads to a correction and when the runner withholds acceptance. The exercise builds the CLI and uses Git, SQLite, the locked Codex SDK and a local Docker checker. A script supplies the model responses. Plan review, role decisions and usage data are synthetic. This measures the delivery workflow on a small Node.js example. It cannot establish model quality, actual cost or JVM readiness.

Use the pinned Node installation and locked dependencies above. Use the local Docker CLI at `/usr/local/bin/docker` with its Unix socket at `$HOME/.docker/run/docker.sock` or `/var/run/docker.sock`. Start Docker and make sure the [reviewed fixture](../ai-runner/tests/fixtures/roles/f6-observations.json) image is already installed. This checkout requires the Linux arm64 image with local ID `sha256:29c7aa180e2d0ab6a8ef00deb96ecd625ba76b061016b5bb52e314e60b72906a`. It is a private test image. If absent, obtain the approved image archive from the fixture maintainer and install it locally before proceeding. The launcher never pulls an image or asks for provider credentials.

```sh
bin/ai-runner-demo --doctor
bin/ai-runner-demo
bin/ai-runner-demo blocked
```

The diagnostic checks only local exercise prerequisites. Each delivery uses a separate private temporary repository. Neither command accepts a project or store path. A successful demonstration means the runner reached the expected state for that scenario.

| Command | What to inspect |
|---|---|
| `bin/ai-runner-demo` or `bin/ai-runner-demo correction` | The first candidate returns 12,501 cents and passes its own test. The independent Docker probe rejects it. The correction returns 10,000 cents after deducting 2,500 from 12,500. One commit on the task branch reaches `ready`. |
| `bin/ai-runner-demo blocked` | The card commit exists, but a stage finding pauses delivery. There is no ready receipt to accept. |

Open `README.md` in the printed result directory. Compare `changes.diff`, the status and the private report with the current task branch. The seed checkout remains on `main`. Keep the original result directory, linked worktree and ai-config checkout in place while inspecting the run. Temporary files can disappear during system cleanup.

Only the ready example offers an acceptance command. Review the exact commit, receipt and generated test runtime first. Running that command loads the original private synthetic runtime and records your decision for this local exercise. It does not merge or push. Never reuse this runtime, approval or store for real work. When finished and all processes have exited, remove only that exercise's private directory.

## Try a disposable draft

From the ai-config checkout root, create a disposable Git repository and a separate
private SQLite store. Save the supplied sample as a draft and inspect the same
reference from fresh CLI processes.

```sh
runner_entry="$PWD/bin/ai-runner"
umask 077
runner_scratch=$(mktemp -d "${TMPDIR:-/tmp}/ai-runner-v2.XXXXXXXX")
runner_scratch=$(cd "$runner_scratch" && pwd -P)
runner_project="$runner_scratch/project"
mkdir -m 700 "$runner_scratch/home" "$runner_project"

runner() {
  HOME="$runner_scratch/home" "$runner_entry" --home "$runner_scratch/home/store-v2" "$@"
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
runner --json report example
runner export example --to "$runner_scratch/report.json" --authorize
runner backup --to "$runner_scratch/backup" --authorize
"$runner_entry" --home "$runner_scratch/backup" --json status example
```

Expect revision 1 in `draft` status, a `sha256:` plan reference, zero model
sessions and an observational resume. Report and export show the local observation inventory. The backup returns the same saved checkpoint. `start` writes the initial planning
record. `save-plan` writes the draft and its event. The sample uses zero budget,
paused consumers and placeholder checker identities, so it is for planning
inspection. The Git fixture has one initial commit on `main` and no task or
worker branch. Keep using the explicit store path when reopening the example. Once finished, remove the disposable directory named by `$runner_scratch`.

See [backup and recovery](runner-recovery.md#back-up-and-inspect-a-store) for the store requirements and what the snapshot includes. The Git adapter checks a canonical primary, local SHA-1 checkout with a `main` ref before plan approval.

## Choose a delivery mode

The same approved profile governs both modes. Save a version-1 `{profile, plan}` document with the exact canonical target repository, local target and task branch, current human `identity`, role settings, scope, checker recipes and evidence requirements, limits and consumer counts. Use the [profile and evidence design](runner-design.md#profile-and-cli) and the [draft example](../ai-runner/tests/fixtures/cli/local-plan.json) to prepare it. A reference binds the full profile and plan to its Git baseline and revision. Changed requirements or approval inputs require an independently reviewed replacement and a new human decision.

### JVM draft compatibility

The CLI can also save and reopen a version-2 JVM draft. It binds the approved runtime, issuer, spending allocations and fixed Maven or Gradle recipes, including wrapper and Spring Boot packaging inputs. See the [synthetic profile builder](../ai-runner/tests/fixtures/jvm-profile.ts) and [receipt examples](../ai-runner/tests/fixtures/jvm-contracts.ts) for the shapes. The examples contain synthetic pins and cannot run a real build.

Version-2 support currently ends at draft inspection. The old plan-review record cannot approve a JVM draft, and an invalidated JVM version cannot be replaced with a version-1 profile. A matching schema alone does not establish a trusted launch or execution result. The following execution instructions apply to version 1.

### Independent plan review prerequisite

A fresh installation can save and inspect a draft. It stops before approval because this package supplies no production plan-review issuer or CLI setting to configure one. `plan-review` attaches a passing receipt already recorded for the exact run and saved plan reference. `approve` requires that attached receipt. Keep the draft and report the missing integration if you have no trusted source. Standalone planning and review are available through the [delivery skill](../skills/deliver-task/SKILL.md).

To move past draft, a trusted external integration must independently verify a passing review of the exact saved plan by a reviewer distinct from its author. The integration records the verified receipt through the existing [programmatic plan-review adapter](../ai-runner/src/infrastructure/sqlite/ledger.ts). A review summary or human approval alone cannot supply this receipt. Leave the store under the runner's ownership and use test fixtures only for offline verification.

### Prepare for live delivery

1. Identify the trusted integration that will record the [independent plan review](#independent-plan-review-prerequisite) in the selected store. If you have no issuer, stop tracked work at draft. To develop the missing integration itself, use [standalone planning](../skills/deliver-task/SKILL.md) and, after approval, [standalone implementation](../skills/implement-change/SKILL.md).
2. Obtain a reviewed module whose default export implements [Runtime](../ai-runner/src/infrastructure/config/execution.ts) and meets the [Codex and Docker requirements](../ai-runner/src/interfaces/application/README.md). Install the checker image locally. Before saving the real plan, match its OpenAI/Codex roles, runtime version, checker manifest digest, probes and immutable image ID to this installation. Set the approved budget and consumer counts. The disposable example uses a Claude reviewer, placeholder digests, paused consumers and a zero budget.
3. Keep the module outside repositories, worktrees, projections and the store. Use its absolute, canonical path without symlinks. The [runtime loader](../ai-runner/src/infrastructure/config/composition.ts) checks file ownership and permissions on the file and parent directories. The operator must own the file and only the owner may have write permission. Never use a test fixture as the runtime.

From the ai-config root in the shell that will run delivery, replace the example path with the installed module. These commands select the module for this shell and check that the file is readable. They do not load or validate it.

```sh
export AI_RUNNER_RUNTIME='/absolute/path/to/reviewed/runtime.mjs'
test -f "$AI_RUNNER_RUNTIME" && test -r "$AI_RUNNER_RUNTIME" && printf '%s\n' 'Runtime file is readable'
```

If the message is missing, check the path and permissions. Use the [command matrix](#manual-command-matrix) to save the plan. Have the issuer record the passing review for the returned run ID and plan reference, then attach it with `plan-review`. Only the owner can approve that revision. Changing the profile requires a new review and approval.

`execute ID --preview` shows the checkpoint without loading the runtime. The runner checks the module, profile and local image during authorized execution. A successful live start can immediately launch paid sessions. Never use it as a configuration test.

### Start an approved run

The v2 CLI executes registered deliveries with a **version-1 profile** and OpenAI/Codex roles. [JVM profile version 2](#jvm-draft-compatibility) supports drafts only. The Anthropic preview resolves settings for standalone use. Both execution modes require the same approved plan and configured runtime.

- **Manual mode.** Preview the eligible assignment with `assign ID CARD --ref REF --preview`. Request each trusted operation from the same CLI when its checkpoint admits it. This supports stepping through delivery with the automatic supervisor stopped. The same run ID, profile, authority, ownership and receipts apply.
- **Automated mode.** Preview with `execute ID --preview`. The owner starts a foreground delivery with `execute ID --ref REF --live --authorize`. It advances through eligible assignments, required checks, independent reviews and local commits, then reports its checkpoint. Once either `assign --live` or `execute --live` has recorded a start for this run and plan reference, [inspect the checkpoint](runner-recovery.md#inspect-the-checkpoint) before continuing with `execute ID --ref REF --resume --live --authorize`. No model session is needed to coordinate, poll or wait. There is one live writer per run, and separate runs can use the same host and repository with their own owned resources.

The runner persists open questions, releases only authorized work and can continue independent cards while a dependency waits. A changed requirement returns control to planning. Mandatory checks run against the exact copy after worker exit, with Docker networking disabled. Must fix and Should fix block commits and handoff. The owner reviews the current handoff and decides whether to accept the exact verified HEAD. The runner operates on its approved task branch. Optional target synchronization with the pinned local main tip requires approved policy, fresh checks and independent review. The [conflict procedure](../skills/resolve-conflict/SKILL.md) also works as an explicitly invoked standalone skill with the relevant revisions, hunks, scope and intent supplied by the caller.

## Manual command matrix

For [project tasks](project-tasks.md#script-individual-decisions), use the separate `task` commands. For the table below, run each command with `bin/ai-runner --home "$store"` from the runner checkout, or use that launcher's absolute path. `ID` is the recorded run, `REF` is its exact plan reference and `RECEIPT` is a trusted receipt identifier. Replace placeholders before invoking an operation. Run `--json status ID` between effects to read the next checkpoint. `--json` changes the output format.

| Phase | Current CLI | Legacy differences |
| --- | --- | --- |
| [Project guidance preview](project-tasks.md#preview-guidance-offline) | `task preview FILE [--config FILE]` reads a one-step example and pinned sources offline. | Live steps declare subjects for their exact paths. |
| Register | `identity`, then `start ID --repo PATH --authorize` | `start ID BRIEF`, `init` and `--codex` belong to v1. The goal is part of the v2 plan. Start records a baseline and keeps Git unchanged. |
| Inspect | `list`, `status ID`, `resume ID`, `compare ID OTHER_ID`, `plan ID [CARD]`, `evidence ID RECEIPT`, `execute ID --preview` | Plain `resume` reads state. Comparisons require distinct v2 runs from the selected store. |
| Save a draft | `save-plan ID --authorize < plan.json` | A fresh install can save and inspect the draft. Continue to approval only after the [trusted integration](#independent-plan-review-prerequisite) records the exact passing receipt. |
| Attach review and approve | `plan-review ID --ref REF --receipt RECEIPT --authorize`, then `approve ID --ref REF --authorize` | `plan-review` consumes an existing independent receipt. The package supplies no CLI issuer. Legacy positional reviewer and approval evidence are unsupported. |
| Record a planning question or answer | `ask ID QUESTION --consequence TEXT --recommendation TEXT --authorize`, `decide ID QUESTION --generation N --kind clarification --answer TEXT --authorize` | Use an exact question ID and generation. Include `--ref REF` once a plan exists. |
| Answer an execution question | `resolve-question ID QUESTION --ref REF --generation N --kind clarification --answer TEXT --authorize` | Use `requirement-change` for changed scope. Legacy `report-question`, `retry-question`, `block` and `unblock` are unsupported. |
| Replace a plan | `replan ID --ref REF --reason TEXT --authorize`, then `save-plan ID --ref REF --authorize < replacement.json` | Use the invalidated reference when saving the next version. Repeat review and approval. Use `approve-baseline ID --ref REF --authorize` for a replacement after execution when required, with `--completed CARD[,CARD]` for incorporated historical cards excluded from the new plan. |
| Assign work | `assign ID [CARD] --ref REF --preview` or `assign ID [CARD] --ref REF --live --authorize` | The trusted runner owns worktree creation and launch. The worker name argument, `worker`, `register-claim` and `release-claim` are legacy only. |
| Test, review, correct and record | Run the eligible `check`, `review`, `fix` or `verify` as `COMMAND ID --ref REF --live --authorize`. Run `record ID --ref REF --authorize` to incorporate approved evidence. | Free-text results and external Git effects cannot mint receipts. `fix` uses current trusted correction evidence. |
| Hand off and accept | `ready ID --ref REF --authorize`, then inspect the HEAD and `evidence ID RECEIPT`. Only the owner runs `accept ID --ref REF --receipt RECEIPT --authorize` with the current verified receipt. | Handoff and acceptance use the trusted evidence for an exact local HEAD. They reject legacy text attestations. |
| Reconcile and back up | `reconcile ID --ref REF --inspect`, `backup --to ABSOLUTE_NEW_DIRECTORY --authorize` | See [writer inspection before or after a draft](runner-recovery.md#inspect-the-checkpoint), [interrupted effects](runner-recovery.md#inspect-an-interrupted-effect) and [backup scope](runner-recovery.md#back-up-and-inspect-a-store). |
| Report and export | `report ID [--session SESSION \| --card CARD \| --role ROLE]`, `export ID --to ABSOLUTE_NEW_FILE --authorize` | Reports show recorded time, context, usage, charges, failures, retries and review outcomes by session, role, card and task where observed. Use `compare` for multiple runs. Export supports the same slice selectors. |
| Check comparison prices | `prices`, `refresh-prices --authorize`, `import-prices --date YYYY-MM-DD --digest SHA256 --authorize < pricing.md` | [API equivalents](#token-usage-and-api-equivalents) use their own evidence in this store. |
| Attach external usage | `import-usage ID --ref REF --file PATH --binding PATH --source SOURCE --digest SHA256 --authorize` | Usage is reporting evidence for an approved revision. See [source and scope requirements](#external-planning-and-coordinator-usage). |

## Token usage and API equivalents

After `start`, inspect the private store and explicitly capture the [OpenAI Standard text token table](https://developers.openai.com/api/docs/pricing/) for each UTC day on which attempts start. A retry starting after midnight needs a new capture. Only the refresh command contacts the [pricing endpoint](https://developers.openai.com/api/docs/pricing.md). It sends a public HTTPS GET with no model request, authentication or repository data. The runner includes eight GPT-6 family entries from 2026-12-27. It never uses that snapshot on another day.

```bash
bin/ai-runner --home "$store" prices
bin/ai-runner --home "$store" refresh-prices --authorize
bin/ai-runner --home "$store" --json report "$id"
bin/ai-runner --home "$store" --json report "$id" --role implementer
bin/ai-runner --home "$store" export "$id" --to "$private_dir/usage.json" --authorize
```

For offline recovery, use an archived, independently dated copy of the official Markdown. Verify its date and SHA-256 against the archive before importing. The operator attests the source day. A digest checks the bytes and cannot establish the date. Never assign today's table to an earlier day. The import accepts up to 256 KiB of UTF-8 and reads only the explicit Standard short-context columns. Identical evidence retains its original acquisition time. Conflicts for an existing model and day reject the entire batch.

```bash
bin/ai-runner --home "$store" import-prices --date "$utc_day" --digest "$archive_sha256" --authorize < "$private_dir/pricing.md"
```

Read `detail.totals` for input, cached input, output and reasoning tokens. Cached input is a subset of input. Reasoning is a subset of output. Missing measurements stay unknown. Select one session, card or role for its totals. The export contains the private detail object directly. `apiEquivalent.knownUsd` sums priced segments once. `totalUsd` stays null for incomplete coverage. Each priced segment shows its rate date, source, tier, rates, acquisition time, model basis and private aliases. `prices` lists the local catalog with the model IDs and source digests.

For example, 100 input tokens including 20 cached, and 10 output tokens on GPT-6.2 Sol at the bundled rates yield `(80 × 2 + 20 × 0.10 + 10 × 10) / 1000000 = 0.000262 USD`. The comparison assumes Standard short context, excludes cache write surcharges, long-context uplifts and tools, and labels a requested-model fallback when the observed model is unavailable. It requires a verified stopped attempt with a start date and matching prices. Token counts require a verified SDK stop and matching receipt. The runner checks both thread indexes when it captures the counters and retains the original thread owner. After an interrupted capture, a report can recover counters for that same attempt even if an index later changes. A different reservation cannot take ownership. Older stops without capture evidence still require both current indexes. A fresh lookup of an actual charge always requires current ownership and both current indexes. Incomplete or quarantined coverage keeps the selected total unknown. Invalid price data leaves usage and charge reporting available. An unpriced segment can still show its token counts. A list-price comparison never determines actual charges, subscription credits, budget availability or permission to launch. Subscription execution remains unavailable without provider-enforced protection against extra charges and verified settlement.

## External planning and coordinator usage

Use a private, independently observed `client-export` or `provider-export` normalized to the runner's version-1 JSON shape. The binding selects the exact approved plan, source ID and SHA-256 of the supplied file. Each segment names its category, session, segment, assignment, attempt, UTC start and end, and a pricing source or `null`. The observation carries the same identifiers, run ID, approved reference, planning revision, observation time and an exact decimal string charge or `null`. Select paths outside repositories and use files accessible only to the local owner. Review the [synthetic binding and observation](../ai-runner/tests/component/delivery/usage.test.ts) for the exact field names. Record planners under `planning`, independent plan reviewers under `plan-review` and external coordinators under `coordination`. The roster also covers `setup` and `manual`. Use `absent` only with evidence the actor did no work, `present` when observed and `unknown` when coverage is incomplete.

For a run with independently observed USD 3 execution, `report ID` can show USD 3 execution and an unknown team total when the planner's session is missing. Import a trusted USD 2 planning segment scoped to that exact approval, with the other actor categories accounted for, and the report shows USD 2 planning and USD 5 team total. If the coordinator also performed external work, account for it through the same procedure with its own assignment and session. Repeating the exact import returns `duplicate` and leaves the totals unchanged. Incorrect scope, conflicting observations and reuse of runner execution identities are refused. Estimated historical costs belong outside independently observed charge totals. The [synthetic delivery component](../ai-runner/tests/component/delivery/refund.test.ts) exercises the exact USD 3, USD 2 and USD 5 example and repeats the import. The [usage adapter tests](../ai-runner/tests/integration/usage-import/local.test.ts) cover scoped inputs, duplicate detection and missing observations.

From the runner checkout, with a prepared report store and the private normalized input and binding, use the same source ID and digest recorded in the binding for both imports.

```sh
runner=bin/ai-runner
digest=$(shasum -a 256 < "$observation_file")
digest=${digest%% *}
"$runner" --home "$store" --json report "$run"
"$runner" --home "$store" --json import-usage "$run" --ref "$ref" \
  --file "$observation_file" --binding "$binding_file" --source "$source" --digest "$digest" --authorize
"$runner" --home "$store" --json report "$run"
"$runner" --home "$store" --json import-usage "$run" --ref "$ref" \
  --file "$observation_file" --binding "$binding_file" --source "$source" --digest "$digest" --authorize
```

A selected approval may be historical while a replacement is pending or after the task is accepted. Team totals require coverage across approved revisions. The approval-to-acceptance subtotal requires a verified acceptance time. Source data supplies usage and charge observations, not authority to review, commit, approve or accept. The CLI consumes the selected normalized file and binding. It does not retrieve provider invoices, authenticate their issuer or infer a scoped charge from a session transcript or aggregate invoice.

## Verify the package

From the checkout root, [select the pinned Node version and install the locked dependencies](#build-and-preview-models). Run these commands in sequence. Compiled CLI tests can rebuild the same `dist/` directory.

```sh
npm --prefix ai-runner run check
npm --prefix ai-runner run test:fast
```

`check` runs type checking, lint, formatting, architecture checks, unit tests and contracts. `test:fast` runs unit, contract and integration tests with two workers. The [JVM transfer](../ai-runner/tests/integration/checks/AGENTS.md) and [pricing](../ai-runner/tests/integration/cli/api-pricing.test.ts) tests need permission to listen on temporary ports on `127.0.0.1`. Each fast test has at most ten seconds including setup and cleanup. Some operations have shorter deadlines.

For focused coverage of [project tasks](project-tasks.md), use `npm --prefix ai-runner run test:project` to include the assembled workflow. These tests use disposable fixtures and start no live model sessions.

For complete verification, follow the [local image and test instructions](../ai-runner/src/interfaces/application/README.md#verify-a-local-checkout). Run `test:docker` with `AI_RUNNER_CHECKS_DOCKER=1` and the reviewed checker image. Run `test:e2e` separately for timed component coverage. It checks the image before starting. The [native Codex](../ai-runner/tests/integration/codex/AGENTS.md) tests have a separate opt-in. Report skipped cases separately. See [test levels and timing](../ai-runner/tests/AGENTS.md#feedback-time) and [offline distribution setup](../ai-runner/tests/component/distribution/AGENTS.md).

## Troubleshooting

- If the build is missing, use the launcher's local install and build instructions. The rules installer never provisions the application.
- If a run is missing, check its exact ID, owner, store and runner version. Legacy tasks stay with their original checkout, Docker volume and integration worktree.
- If a live preflight fails, check the exact approved runtime version, provider/client, checker manifest, local image ID, socket and policy. Preserve the plan and inspect the reason before changing any setting.
- If Git or receipts differ, or a writer or effect is uncertain, use the [recovery guide](runner-recovery.md) to inspect custody and the observed effect before resuming.
- Keep the private store, reports, worktrees, provider traces, credentials, personal information and unredacted project data out of tracked files and public reports. Use the [backup and inspection procedure](runner-recovery.md#back-up-and-inspect-a-store) before selecting a restored store.
