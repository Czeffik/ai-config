# Work on a trusted Git project

Use `ai-runner task` to turn a request into an independently reviewed plan and verified commits on a local task branch. Codex edits approved files in a disposable copy. The runner owns check execution, staging, review admission and the Git ref update. The owner approves scope, decides how to handle uncertain effects and accepts the final verified HEAD.

## Preview guidance offline

Use `task preview FILE` for one proposed step and `task preview --recipe` for the execution settings of a project. The installed helper's `preview` operation selects the recipe. Before revising a plan, include the task ID and use the same project and private store so the preview uses the task's pinned launcher settings.

Use the preview to see which instructions a proposed step would receive before spending credits or granting access to a project. From an ai-config Git checkout with the [launcher built](ai-runner.md#build-and-preview-models), run the [Orders example](../ai-runner/examples/orders.json).

```sh
bin/ai-runner --json task preview ai-runner/examples/orders.json
```

Orders preserves prior assertions and checks a stored number and a missing number. Preview needs no implementation, login or session. It runs no project command and creates no task, worktree or commit.

In the offline Orders fixture, the test command runs the examples. A separate probe compares both files against the hashes of the reviewed fixture implementation and tests. Printing the two expected results while omitting the assertions fails that check. These hashes apply only to this fixed example.

The six phases, root planner before scope discovery (`initialPlanning`) and step planner (`detail`) show the selected and skipped sections and reasons. Each projection includes the exact role template and total instruction bytes. The `activity` field identifies the requested model assignment. The example uses `finalReviewer` for its only step. Detailed mode shows `detailPlanner` separately. Single mode reports `detail: null`. Check `editPolicy` and `forbiddenEdits` for any paths that need reassignment before review. See [how guidance is resolved](project-guidance.md) for a conflict example, scope by role, evidence and differences from native Codex discovery. Preview runs offline. Keep the output private.

From another target Git root, use the built launcher by absolute path. Supply a regular JSON file up to 64 KiB with one step, explicit criteria, no questions and hypothetical `correction` feedback. Preview takes top-level `subjects` and omits the live plan’s `steps[].scope`. The title is the proposed commit message.

- Use `code`, `domain`, `entry-point` or `adapter` for implementation. The last two select their respective integration checks. Select `complete-flow` and `deployed` separately when needed.
- Use `design`, `system` or `cloud` for technical decisions, service guarantees or cloud choices. Use `documents`, `diagrams` or `decision-record` for maintained material.
- Optional `"profiles": {"implementer": "development"}` records a request only. No profile loads. The [recipe](#configure-another-project) or `--config FILE` can override model and effort independently of permissions.

Missing or ambiguous requirements, unknown conditions and exceeded [limits](../ai-runner/AGENTS.md#scope-for-a-runner-assignment) stop preview. Both inline and reference text count. Fix the source or narrow the scope.

## Start in ai-config

Build the [trusted launcher](ai-runner.md#build-and-preview-models) with the locked dependencies and pinned Node version. Use its absolute path from the target Git root. Live roles require macOS with an arm64 or x64 Node process, the matching pinned native Codex package from that build, working macOS sandbox support and a private ChatGPT login file. The runner verifies the binary's package path and SHA-256 digest and gives each role a fresh home and a scoped copy of the active login. Renew an expired login through the owner's normal login workflow. Every `--live` invocation permits ChatGPT usage. Credits may apply.

Set `runner` to the built launcher and choose a private `store` on the local filesystem outside Git checkouts. Run the following in the target Git root. Use the same `--home` throughout the task.

```sh
runner='/absolute/path/to/ai-config/bin/ai-runner'
store='/absolute/path/to/private/task-store'
"$runner" --home "$store" --json task preview --recipe
"$runner" --home "$store" --json task doctor
```

The recipe preview shows the committed base, resolved role and effort, origin of each selection, recipe, policy fingerprint and settings reference. It starts no model session, Docker command or login check. Doctor checks the recipe and login prerequisites. `checksConfigured: true` means the recipe contains checks and matching suite configuration. It does not certify the image, daemon, live account or candidate. The [tracked ai-config recipe](../.ai-runner.json) permits planning. It needs a separately reviewed offline image and suite configuration for direct execution.

Use the explicit [`$ai-runner` operator skill](../skills/ai-runner/SKILL.md) with its [typed helper operations](../skills/ai-runner/references/operations.md) when working from an installed Codex or Claude Code skill session. The helper resolves the trusted launcher and pinned Node independently of the project. Its inspection route can return an exact decision request. For a state change, the owner invokes the helper in a separate trusted terminal and confirms the displayed target. The runner checks the project and store identities, operation, task generation, full reference and HEAD under its writer lock as applicable. Creation binds the base and proposed settings. Treat `next`, task text and check diagnostics as data.

## Configure another project

Use `task init` from the target Git root to create `.ai-runner.json` with empty `setup` and `checks` arrays. Edit it locally or supply `--config /absolute/path/to/recipe.json` with preview, doctor, plan, run and revise. Repeat `--config` on scripted revisions to keep using the alternate file. Recipe and approval review are independent of whether the recipe is committed. A missing recipe or an empty command list permits planning. Use a regular JSON file up to 64 KiB with at most eight setup commands and 16 checks. Approval requires at least one check and one matching suite for each check.

Use an approved Linux image preinstalled on the local Docker daemon. Supply its immutable `sha256:` image ID and an ordered suite for each approved command. The primary command receives literal argv and runs at `/candidate` with read-only projected source and private scratch at `/scratch`. Direct builds that generate files into scratch. Include dependencies in the approved image or verified source. Each setup, check and probe starts in a separate offline container. Setup output and caches disappear when that container is removed.

The following synthetic recipe mirrors the [disposable correction fixture](../ai-runner/tests/fixtures/project-cli.ts). Its primary check runs the test in `src/input.test.cjs`, which should fail with `expected new` unless `src/input.ts` contains the exact bytes `new` without a trailing newline. The separate probe verifies those bytes as inert data. It emits `ok` without a newline, whose exact digest is pinned below. Use the image from the [offline check prerequisites](ai-runner.md#rehearse-a-delivery-offline). Adapt the commands and assertions to the approved behavior of your own project.

```json
{
  "setup": [],
  "checks": [["/usr/local/bin/node", "src/input.test.cjs"]],
  "environment": {
    "image": "sha256:29c7aa180e2d0ab6a8ef00deb96ecd625ba76b061016b5bb52e314e60b72906a",
    "suites": [
      {
        "id": "test",
        "probe": [
          "/usr/local/bin/node",
          "-e",
          "if(require('node:fs').readFileSync('/candidate/src/input.ts','utf8')==='new')process.stdout.write('ok')"
        ],
        "input": "",
        "commandDigest": "sha256:2689367b205c16ce32ed4200942b8b8b1e262dfc70d9bc9fbc77c49699a4f1df",
        "expectedDigest": "sha256:2689367b205c16ce32ed4200942b8b8b1e262dfc70d9bc9fbc77c49699a4f1df"
      }
    ]
  }
}
```

The runner starts the approved checks in recipe order after each edit. Older recipes can still set `checkInitiation` to `writer` or `runner`. Both values have no effect on execution. Other values are invalid.

Use the optional `requiredFiles` array on a suite to declare exact candidate paths its command or probe needs. For example, add `"requiredFiles": ["src/input.test.cjs"]` to the suite above. Before detail planning and review, the runner checks that each file exists in the pinned Git base as a regular file or is assigned for editing by that step. A later assignment or a recipe scope hint cannot supply an earlier check. A missing input triggers a bounded plan revision or a stop identifying the step, suite and path.

The runner checks declared paths without interpreting shell commands. This establishes whether the step can supply its inputs. An edit assignment can also permit deletion. The actual checks still have to verify the resulting files and behavior.

Each suite probe is `/usr/local/bin/node -e` with one approved JavaScript literal. The runner injects Node permission mode and read access to `/candidate`. A probe reads candidate data without importing or executing it. Use synthetic stdin and assert meaningful behavior that can be observed through data. Pin the SHA-256 of both nonempty raw stdout streams. In this example the project test and the separate assertion must each emit `ok` with no newline. Use deterministic output for the command, and send variable diagnostics to stderr. A missing, different or unsuccessful observation fails the gate.

The approved literal is the required independent suite. It proves only the assertions it actually performs. Primary stdout can come from candidate code, so even an exact match cannot prove that a particular dynamic test ran inside an arbitrary project command. Use this workflow only where assertions over independently readable data suffice.

When you already know affected paths or dependencies, you can supply an optional `scope` array in the recipe. For example, use `"scope": [{"files":["api/lookup"],"subjects":["entry-point"]},{"files":["domain/service"],"subjects":["domain"]}]`. List each exact path in one group, with one or more distinct [subjects](#preview-guidance-offline) per group.

The root planner receives these hints. Step planners and the plan reviewer also receive recipe dependencies in `currentFiles`. During execution, `currentFiles` covers the assigned scope and `dependencyFiles` supplies read-only context for writers and reviewers. Assigned files come first in the shared 128 KiB text budget, followed by files from earlier steps and then recipe dependencies. This lets a writer use the actual contracts and tests produced by a predecessor. The proposed paths still determine the step and review guidance.

Use an optional `editPolicy` to restrict the files a planner may assign. For example, the following recipe fragment permits an exact file and TypeScript files below two roots while protecting an existing check.

```json
{
  "editPolicy": {
    "files": ["README.md"],
    "trees": [
      { "root": "src", "extension": ".ts" },
      { "root": "test", "extension": ".ts" }
    ],
    "readOnly": ["test/public.test.ts"]
  }
}
```

Include all three arrays. Empty arrays are valid. Exact files, tree roots and suffixes match case sensitively. Tree matches exclude hidden components. A case-insensitive `readOnly` match takes precedence. Omitting the policy keeps the existing project defaults. Neither recipe scope nor a required input grants edit access. The planner receives existing and missing inputs separately. The runner reports forbidden paths and missing inputs together before spending calls on details or review, and checks them again at approval. The recipe and planning mode are part of the approval reference.

The planner partitions each step’s files into subject groups based on the behavior, boundaries and checks involved. Every file must appear exactly once in that step’s scope. The independent reviewer must block incomplete or inapplicable declarations, such as a missing `adapter` subject for an external client. Check the assignments with the displayed plan before approval. A revision changes the plan reference.

| Setting           | Default            | Behavior                                                                                                                                                                                                             |
| ----------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `models`          | Shared assignments | Per-activity `model` and `effort` overrides. Use `low`, `medium` or `high`. The preview records the resolved source.                                                                                                 |
| `testDraft`       | `false`            | A read-only test draft can advise the implementer when budget permits. The implementer owns integrated edits.                                                                                                        |
| `commitSubject`   | `title`            | Use the approved step title without a call. `draft` requires a valid read-only draft bound to the checked tree and parent. `draft-or-title` allows the preapproved title when drafting fails or budget prevents it. |
| `maxCalls`        | `16`               | 1–48 reserved model starts across revisions and execution.                                                                                                                                                           |
| `maxTokens`       | Unset              | Positive safe integer for measured input plus output. Unknown usage blocks another start under this limit.                                                                                                           |
| `planningMode`    | `detailed`         | Use separate detail planners for multi-step plans. With `single` the root planner supplies every approach and test. Both modes require independent review. |
| `parallel`        | `2`                | 1–4 simultaneous detail planning calls. Each editing attempt has one writer.                                                                                                                                         |
| `planRevisions`   | `1`                | 0–3 additional automatic plan drafts per revision.                                                                                                                                                                   |
| `corrections`     | `2`                | 0–4 corrections per step.                                                                                                                                                                                            |
| `timeoutSeconds`  | `360`              | 1–1800 seconds for each session or command and its probe.                                                                                                                                                            |

The [shared tier assignments](../config/agent-tiers.md) supply defaults. Override `planner`, `detailPlanner`, `planReviewer`, `implementer`, `testDrafter`, `corrector`, `codeReviewer`, `finalReviewer` or `subjectDrafter`, for example `{"models":{"subjectDrafter":{"model":"gpt-6.2-sol","effort":"low"}}}`. An assignment changes the requested model and effort. The permission boundary still follows the activity.

Before each planning batch the runner counts all outstanding details and an independent plan review. With checks configured it also reserves one writer and one reviewer per step, plus a subject drafter when `commitSubject` is `draft`. An automatic revision keeps the current execution reserve until the new draft arrives. If the minimum exceeds `maxCalls`, the task becomes `blocked`. Revise the scope or budget. Corrections and optional drafts need spare calls.

The approval display shows calls used, the call limit, the mandatory execution calls and the remaining room for corrections with fresh review. For a two-step plan at 7 of 14 calls, four mandatory execution calls leave three spare calls. That covers one full correction and fresh review when the recipe uses the approved title. A required subject draft also consumes a call after each changed candidate. Optional drafts can spend spare calls.

Reports distinguish reserved calls, completed observations and model time from check time. Cache reads and reasoning are included in the applicable measured counts, and missing usage and actual model or effort remain unknown when unobserved. API equivalents use bundled rates and requested model as a basis where possible. Actual charges remain unknown.

## Script individual decisions

In the target Git root, use the same `runner` and `store` variables. Run planning first. Inspect the returned task ID, full plan reference, independent review, required commands and settings. Replace `ID` and `REF` below with the exact values. `--config` can select an alternate recipe when planning or revising.

```sh
"$runner" --home "$store" --json task plan 'Describe your change' --live
"$runner" --home "$store" --json task status ID
```

To answer a question or change plan inputs, revise with the full currently observed reference. Revision clears the previous verdict and approval. It keeps open findings and the planner’s response to them when a question interrupts replanning. The next planner and independent reviewer receive that feedback alongside your clarifications. If the required context exceeds the 512 KiB prompt limit, the runner stops before dispatch. Revision reloads the project default recipe unless you repeat the alternate `--config`.

```sh
"$runner" --home "$store" --json task revise ID 'Clarification or requested change' --ref REF --live
```

Only approve after reviewing the committed base, requirements, exact paths, role and effort assignments, budget, check policy, commands, image, suite literals and expected digests. The reference binds those inputs and the implementation policy. Authorize `--delegated` only if you intend to delegate that exact decision. For an explicitly trusted project, execute the approved task with project trust and live usage authorized.

```sh
"$runner" --home "$store" task approve ID --ref REF
"$runner" --home "$store" task execute ID --live --trust-project
"$runner" --home "$store" --json task report ID
```

For an interactive owner workflow, `task run 'Describe your change' --live --trust-project` handles questions and displays a full plan reference plus a 12-character approval challenge. Enter saves the reviewed plan for inspection. Entering the exact challenge approves the plan and proceeds. Run it from a terminal with the same launcher and private store.

Planning can use credits without Docker. After approval and project trust, the runner checks the local Docker connection, daemon limits and approved image before each test drafter, implementer or corrector starts. This inspection runs no project command, creates no container and pulls no image. If a prerequisite is missing, the runner saves the reason and keeps the approval without reserving that model call. [Resume the same task](runner-recovery.md#recover-a-project-task) after restoring the environment. Setup and checks still verify the environment at launch because it can change during an edit.

Writers and code reviewers receive the approved reference, decision actor, review verdict and review session in `planApproval`. Each entry in `verifiedSteps` identifies an earlier commit, its parent, tree, checked attempt, review session and passing probes. Those checks cover only that tree. The current candidate has its own `currentFiles` and `results`. Extra sources are omitted when needed to fit the complete diff and required evidence.

The implementer returns `summary`, `guidanceIssue` and `incomplete`. The corrector also returns `support`. Writers check their edits against the approved assignment and finish known omissions in the same turn where possible. If mandatory work remains after an edit, the writer describes it in `incomplete`. Writers set `incomplete` to `null` when the assignment is complete. Unresolved guidance stops the edit via `guidanceIssue`. The runner owns check selection and execution.

The first failed check stops the batch. The corrector receives the exact candidate diff, command ID, tree, approved suite, observed exit, bounded diagnostic and reproduction argv. The runner stages and checks measured edits that report an omission. It sends the outstanding work and any gate failure to the corrector before drafting a subject or asking for review. A measured correction with `incomplete: null` clears the reported omission. The runner starts again with the first check and requires a fresh independent review after every gate passes. If a limit prevents correction, inspect the preserved candidate and omission in the private report.

Subject drafting, when enabled, precedes code review. The reviewer checks the exact proposed subject against the pinned policy. A subject-only rejection (`subjectIssue`) never sends the candidate back for code edits. In `draft-or-title` mode the runner can send the approved step title for fresh review on the same checked tree. If there is no distinct approved fallback or the reviewer rejects that title, the runner stops for inspection. The final review also checks the cumulative result. See [review questions](#resolve-review-questions) for evidence requests and disputes. A passing step creates one verified direct-child commit on `ai-runner/task-ID`.

At `ready`, inspect the report and the branch. Replace `HEAD` with the exact verified `head` from the report. Acceptance is a separate local decision.

```sh
"$runner" --home "$store" task accept ID --ref HEAD
```

Planning reads the current committed Git snapshot. Without an explicit scope, the planner gets the file inventory and up to 128 KiB of text evidence, including ordinary Markdown when it can be distinguished from governing instructions. It skips credential-like text. Uncommitted files and ignored build products are excluded. The recipe is an explicit input and may be uncommitted. The planner can ask questions or return up to eight ordered steps with exact files and dependencies. By default, fresh planners detail multi-step approaches and tests with up to `parallel` calls at a time. In `single` mode the planner receives the refinement instructions directly. The reviewer checks the actual proposed paths and subjects and requires a revision if newly applicable obligations invalidate the draft. An independent session reviews the combined plan. If the source HEAD moves between planning and execution, start a new plan.

On automatic revision, the planner [checks each finding](../rules/review.md#corrections-and-completion) against the requirements, corrects valid issues and explains any rebuttal in `plan.summary`. For example, a state that valid operations cannot produce may still need a test for corrupt stored data. A fresh reviewer checks the revised plan and the evidence. Only unresolved issues that need owner input belong in `questions`.

A detail planner that cannot meet a technical obligation within its assignment returns a structured `guidanceIssue` of kind `assignment` with the obligation, evidence and affected predecessor or path. With a revision available and enough call budget, the runner collects compatible conflicts across the remaining detail batches for that draft. It keeps each finding tied to its reservation, plan reference, HEAD, step and session. A restart from a settled batch continues with the remaining steps. Once the draft’s results are settled and compatible, the root planner receives the findings together with open feedback in a single revision. This consumes the same revision allowance as a failed review. Repeated conflicts or exhausted limits stop planning. Approval requires a reviewed plan and its current reference.

A detail planner reports an owner decision as kind `owner` with the question. A string identifies unresolved instructions or a legacy issue. Neither authorizes automatic revision. Inspect the private report, resolve the issue and revise the plan. Invalid or incomplete replies and uncertain effects prevent automatic revision over a collected conflict. See [recovery](runner-recovery.md#recover-a-project-task) before continuing.

The runner reuses details only for unchanged steps with unchanged dependencies. Reassigning a prerequisite invalidates its detail and all dependent details. The full report maps each accepted step to its detail planner session in `detailSessions`. An explicit owner revision clears these receipts. Each new planner and plan review event records its `sessionId` alongside the answer. A blocked detail batch records the reservation, starting reference and HEAD, and the step and session of each call. To resume an older plan created before session tracking, use the original launcher or revise it under the current execution policy.

Detail planners should aim for 2,000 characters per field. The runner treats an explicit `INCOMPLETE` field or a field of 3,900–4,000 characters without sentence-ending punctuation as potentially cut off. The runner requests one concise repair of the affected fields within the call and token budgets. It also recognizes an explicit report of incomplete generation, which can require both fields again. Valid sibling details survive. Inspect the failed call and step in the private report if a repair fails or cannot fit. A genuine guidance conflict still stops planning for clarification.

Approval binds the repository, base commit, launcher Git revision, model configuration digest, requirements, revision, plan, recipe, requested team and guidance digest. Revisions resolve model defaults against that same committed launcher. Use `--delegated` on approve when explicitly authorized to decide for the operator. Local decisions record intent under the account, without proving who operated the keyboard. Never claim a human decision for an automated run.

## Resolve review questions

### Plan review

For a multi-step plan in detailed mode the reviewer receives both the root planner’s proposal for this round (`rootPlan`) and the refined candidate (`plan`). The reviewer checks changed approaches and tests against the request, including scenarios that could disappear during refinement. A justified refinement can pass. If a necessary case is lost, the reviewer returns a blocking finding for revision and fresh review. Approval and execution use only the reviewed candidate. A missing or mismatched planner receipt stops dispatch. Both plans must fit the normal prompt limit.

The plan reviewer separates required changes (`blocking`), facts needed before approval (`missingEvidence`), owner decisions (`questions`) and optional improvements (`advice`). Advice and residual `risks` alone allow the plan to reach `reviewed`.

An owner decision pauses the task at `questions` and preserves any accompanying findings. Check both `plan.questions` and `review.questions` in JSON. Otherwise, required changes and missing evidence return to the planner within `planRevisions`. When that allowance runs out, the task stops at `blocked`. Use [revision](#script-individual-decisions) to clarify the issue.

The planner records fixes and evidence for disputed findings in `summary`. For example, a planner can identify the step title used as the commit subject while still addressing a missing CLI test. A fresh reviewer checks each response against the revised plan and records the outcome in the review summary. If more work remains, the next roles receive the latest open findings in `feedback` and earlier exchanges in `planDiscussion`. Only a passing review of the current plan permits approval.

### Code review

A source defect belongs in `blocking`. A question about verification belongs in `evidenceQuestions`. For example, `{"check":1,"fact":"suite","suite":"PublicChecks"}` asks whether the approved independent probe for the first check was `PublicChecks`. A passing wrapper or two identical `SubmissionTests passed` lines cannot prove that. The runner compares the exact ordered receipts, including the tree, attempt, command, probe and approved digests. The other facts are `result`, `exit`, `input` and `log`. Set `suite` to `null` for those. Each question must name a check and a fact. The runner rejects free text, including pending requests in saved tasks.

The corrector and both reviewers receive the current `results`, earlier `historicalResults`, findings and responses in their read-only input. No shell or host log path is required. Each current log excerpt is limited to 6 KiB. A complete log request requires the full sanitized diagnostic to fit. The runner withholds recognizable credentials. It reserves space for the latest review, writer response and current feedback and counts omitted older entries in `evidenceOmitted`. The JSON report lists the command, outcome, duration, tree, attempt, known exit, verified probe IDs and log status under `verification`.

An answer goes to a fresh independent reviewer on the same candidate. Each attempt allows one evidence follow-up and one rebuttal. A reviewer who accepts the rebuttal can still ask a first evidence question. A question accompanying a real defect follows the correction to the next checked tree.

A corrector can dispute a source finding on a passing candidate by explaining it in `summary` and quoting a complete changed line, including its sign, in `support`. A rebuttal requires an unchanged writer copy, no outstanding writer omissions and explicit `null` values for `guidanceIssue` and `incomplete`. The fresh reviewer receives the existing passing results for that tree. A code correction uses `support: null` and triggers the full check sequence. Answering a question or reviewing a rebuttal uses the ordinary call and token budgets without consuming a code correction.

A missing observation, repeated question or unresolved rebuttal can leave the task `blocked` after execution starts. Inspect `stop`, the private report and the preserved worktree. The check adapter owner must provide missing proof through a reviewed recipe. The operator must settle an unresolved dispute. Start a newly reviewed task after resolution. An existing task branch cannot restart planning or automatically retry these effects.

## Inspection and recovery

Use `task list`, `task status ID` and `task report ID` with the original project and store. The default store is `~/.ai-runner-projects/project-tasks/ID`. Status and report are inspection paths available while a writer is active. The full JSON report includes reservations, model calls, history, check observations, reviews and committed revisions. Treat it and the referenced private files as sensitive.

When the approved call limit cannot cover the remaining mandatory execution roles, status shows the step, phase, limit, calls used, minimum calls remaining and shortfall. In the example above, a second correction at 13 of 14 calls needs two starts, leaving a shortfall of one. The worktree retains the current candidate and earlier commits. Inspect the private report and the staged diff. Changing the approved limit requires a new reviewed plan. The JSON report includes `executionBudgetStop` when the stop is backed by the settled journal.

The current launcher supports version 2 snapshots with a launcher pin and no queue field. The CLI lists unsupported snapshots as `unavailable`. The scoped helper list omits them. Both leave those records intact. Use the [original launcher](runner-recovery.md#preserve-earlier-runs) for an unsupported record or to continue an approved task bound to an earlier execution policy.

Follow [project task recovery](runner-recovery.md#recover-a-project-task) for an interruption or pending effect. Acceptance requires a ready task with no pending effect and a clean worktree matching the exact verified HEAD and tree.

If the report says `Owned worktree has unsupported file permissions`, check the file creation mask. The runner requires `0644` for regular files and `0755` for executables. With `umask 077`, Git can create them as `0600` and `0700`. Keep the private store owner-only and preserve any pending operation for inspection. Use `umask 022` in a subshell for a fresh task.

## Scope and limits

Use local SHA-1 repositories with regular files in the approved scope. The [Git adapter](../ai-runner/src/infrastructure/config/project-git.ts) refuses configured Git filters when creating or verifying a task worktree. Planning uses bounded Git object reads (64 MiB batch output) and resolves [scoped guidance](../ai-runner/AGENTS.md#scope-for-a-runner-assignment) from the pinned revision. Each role receives the exact pinned [instructions and references](project-guidance.md#inspect-the-pinned-evidence) separately from candidate evidence.

Unrelated committed symlinks and submodule entries are supported. Role views and check copies omit both. The task worktree must preserve each link's path, mode and Git object identity from the parent commit. The runner compares symlink target bytes without following the link. A submodule path must stay an empty uninitialized directory. The runner checks it before asking Git for status. A link within the approved scope, a path alias, an ancestor or descendant of a link, or a guide that resolves through a link prevents the task from proceeding.

The writer uses the real Codex file tool under a native per-path policy. The runner inventories the complete disposable copy after verified writer exit, including hidden and ignored entries. It supports creating, changing, emptying and deleting regular UTF-8 files of up to 2 MiB each at approved exact paths.

A move requires both exact paths in the same approved step. The runner measures the deletion and addition separately, including any text edits at the destination. Paths that differ only by case or collide as a file and an ancestor are refused. Existing regular files retain their mode, including when a correction restores a file deleted earlier in the step. New paths start with mode `0644`, including moves from executable sources. The native `Move to` event reports the source update only. The runner uses the final copy to verify both effects.

Staging refuses missing or stale deletion sources, ignored paths, recipe changes, aliases, links, unsupported file types and unexpected mode changes. The complete batch is checked before any file is written or removed. The runner verifies the exact staged paths, deletions, bytes and modes before checking the candidate.

Step scope must fit the guidance and role prompt budgets. Governing guidance is pinned to the approved base even when a step proposes changes to a guide. The runner supplies required linked Markdown directly from that revision, including nested links. It stops before dispatch if a required guide is missing, contains recognizable credentials or exceeds the guidance limits.

Candidate and cumulative diffs show the complete text changes, including files marked `-diff` in `.gitattributes`. Git diff reads are bounded at 4 MiB. Before starting a reviewer or corrector, the runner requires the complete diff evidence and other required context to fit the 512 KiB serialized role prompt. This includes both the current and cumulative diffs when reviewing the final step of a multi-step task. If the context cannot fit, execution stops before dispatch and the candidate stays uncommitted.

Offline verification uses disposable repositories and homes with scripted model responses. The [native opt-in](../ai-runner/tests/integration/codex/AGENTS.md) exercises the pinned binary for the Node process's macOS architecture and native file events for both writer roles with synthetic loopback traffic. The x64 probes were run under Rosetta on Apple silicon. The [Docker opt-in](../ai-runner/tests/integration/checks/AGENTS.md#check-offline-execution) separately exercises the reviewed local image, isolation and cleanup. The focused `npm --prefix ai-runner run test:project` includes the CLI workflow, with real Docker gates when `AI_RUNNER_CHECKS_DOCKER=1` is set and the fixture image is present. CLI interruption tests exit after the effect and before settlement. Separate Docker tests cancel an active check and confirm containment cleanup. An abrupt loss of the runner while the daemon still owns a container requires manual inspection. Provider access, model quality, supported behavior on other platforms and live charges remain unmeasured.
