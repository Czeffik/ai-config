# Wallet • Codex and ai-runner

**31 December 2026 · 7 configurations · 2 live rounds · 14 original attempts**

**Plain Codex had the lowest cost per working draft.** Plain Codex and Codex with rules each produced two runnable patches that passed the common checks. Plain Codex cost less in both rounds. Rules handled one additional corrupt-input case consistently. **No configuration produced a release candidate.** Every runnable patch accepted an impossible refund history and lacked commits. No runner team produced a patch, even after operator assistance.

**The 30 December changes and overnight follow-ups solved the check-evidence problem in controlled tests. Their effect on a live Wallet delivery remains unverified.** All eight matched task attempts stopped during planning. The two assisted attempts that started an implementer stopped before writing code. Neither group reached the check that caused the previous correction loop.

## Results at a glance

Each row represents two fresh attempts. “Common” requires 2/2 public checks, 6/6 hidden checks, 12/12 architecture rules and a successful submitted suite on that same candidate. Times are active seconds. The cost column sums both rounds, including work that stopped early. A short time to a blocker says little about delivery speed.

| Setup | Round 1 | Round 2 | Common | Release | Median s | USD for two |
|---|---|---|---:|---:|---:|---:|
| Plain Codex | Common pass · 138.3 s | Common pass · 123.8 s | 2/2 | 0/2 | 131.0 | 0.10741 |
| Codex + rules | Common pass · 132.4 s | Common pass · 153.2 s | 2/2 | 0/2 | 142.8 | 0.14519 |
| Codex + rules + skills | Approval withheld · 16.0 s | Build failed · 148.9 s | 0/2 | 0/2 | 82.4 | 0.12697 |
| ai-runner · Terra ×1 | Rules requested · 10.5 s | CI question · 43.8 s | 0/2 | 0/2 | 27.1 | 0.05237 |
| ai-runner · Terra ×2 | Rules requested · 13.1 s | Rules requested · 9.5 s | 0/2 | 0/2 | 11.3 | 0.02067 |
| ai-runner · Sol ×2 | Rules requested · 19.6 s | Rules requested · 12.6 s | 0/2 | 0/2 | 16.1 | 0.04656 |
| ai-runner · Astra ×2 | Missing step context · 53.9 s | Rules requested · 13.5 s | 0/2 | 0/2 | 33.7 | 0.42795 |

Terra is the requested model for all standalone runs. ×1 and ×2 are upper limits on concurrent **detail planners**. One attempt used two overlapping detail planners. Changes to implementation speed or quality from parallelism cannot be estimated from these runs. Runner receipts confirm the requested model assignments. They leave the actual model and effort unobserved. Service tier is unobserved throughout.

- **Delivery funnel.** Five changed snapshots reached grading. One failed to compile and four passed the common checks. Regression verification remained open for all five. Nine attempts delivered no assessable change. No attempt met all product or release criteria.
- **Draft cost.** Plain Codex averaged $0.05371 per common pass. Rules averaged $0.07260, an increase of 35.2%. Rules took 11.8 s longer at the median. The faster workflow changed between rounds. Two observations per configuration support a local choice only.
- **Skills.** The first planner reported it could not complete its review under the temporary path. Approval was withheld. The second reported a successful review after two fixes. The operator obtained human approval for the exact plan. The fresh session reached domain edits and stopped at verification. The existing switch in `Cli.java:20` no longer covered all events. The storage adapter still handled only balances. The official workflow field “completed” records the session ending with an answer. The source failed to build.
- **Host limitations.** Participants reported Git developer-tool resolution failures and some reported restrictions on the supplied check commands. Host Git and a JDK were available independently. A plain session found a bundled JDK and used a workspace-local temporary directory. The exact tool failures are not independently traced in every session. All five snapshots had zero commits and uncommitted changes. Environment differences limit claims about model capability.

## Code organization as a separate outcome

The shared rules aim to make responsibility and location predictable to a human contributor. The four runnable patches passed every structural rule. The assessor credited code organization in both plain submissions and the first rules submission. A financial invariant lived only in the file adapter in the second rules submission. None of the four supplied complete maintained architecture regressions. None offered a commit sequence for a human to review.

The starter already provides the CLI, domain, persistence port and file adapter. The task explicitly names the packages, service and port, even for the plain arm. This tests compliance with a prescribed layout. It cannot establish whether a team would discover those boundaries independently, whether people can locate a rule faster or whether a second integration can be added without duplication. No human maintenance time was measured. Functional pass rates alone cannot answer whether shared rules help organization.

## What the tests missed

| Additional probe on the four runnable patches | Plain | Rules | Meaning |
|---|---:|---:|---|
| Failed payment update, retry and replay | 2/2 | 2/2 | Balance 735 → 734 → 734 |
| Failed refund update, retry and replay | 2/2 | 2/2 | Balance 734 → 735 → 735 |
| Reject impossible refund history | 0/2 | 0/2 | All returned `refunded` for damaged data |
| Reject a file containing only U+0085 | 1/2 | 2/2 | First plain run threw an uncaught exception |
| Detect injected wrong replay in own CLI | 2/2 | 2/2 | All submitted suites failed on the intended assertion |

**The common defect is reproducible.** Open a wallet with 735 cents, pay one cent, refund it and change only the stored balance to zero. There are no outstanding charges. The resulting wallet implies zero original credit despite a recorded refund of one cent. Replaying the key must report `storage-error` under the [desk contract](https://github.com/Czeffik/ai-config/blob/9d5b237d/tests/evals/cases/projects/java/project/README.md). Every runnable patch returned success. The separate experiment that removed the last payment record led to another debit from 732 to 730 in all four copies. That external deletion needs a damage model before it can serve as an acceptance test.

**The reference gate also has a portability problem.** The [official grader](https://github.com/Czeffik/ai-config/blob/9d5b237d/tests/evals_runner/src/infrastructure/wallet_grader.py#L37) compiles the entire submitted suite against the reference before injecting a defect. All five suites referred to `Wallet.Payment`. The reference has a top-level `Payment`. Compilation failed before the mutation stage, so regression stays **unverified**. The grader also expects a specific assertion message.

For a separate diagnostic, identical edits on disposable copies changed the output of a payment replay after refund from `refunded` to `paid`. Each runnable candidate's hidden score fell from 6/6 to 5/6. Each submitted suite changed from exit 0 to exit 1. Three assertion messages matched the diagnostic automatically. For snapshot `a08ca7694`, the trace and the call on line 109 of `SubmissionTests.java` confirmed the expected and actual output manually. The reference control detected the defect too. These results demonstrate coverage of that CLI case only. They leave the frozen grade intact.

**Independent assessment.** The assessor credited code and handoff for both plain attempts. Both rules handoffs passed. The first rules attempt passed code. The second failed it because a domain invariant was enforced only in the file adapter. All four failed constraints, maintained tests and commits. The partial skills patch also failed code and handoff. No submitted history established independently verifiable increments. The maintained suites lacked architecture regressions and complete, reliable failed-update coverage, even where external probes succeeded.

## Did the 30 December changes work?

| Comparable observation | 29 December, P1 | 31 December |
|---|---|---|
| Plain | Common pass, two commits | 2/2 common, zero commits |
| Rules | Common pass, one commit | 2/2 common, zero commits |
| Standalone skills | Common pass, one commit | 0/2 common, zero commits |
| Task runner, closest Terra configuration | Common pass on a dirty patch, second correction timed out | Terra ×2 stopped twice in planning |
| Impossible history rejected | 0/4 runnable patches | 0/4 runnable patches |
| Release | 0/5 including former local mode | 0/14 across all current configurations |

On 29 December the task runner requested another code edit to establish that a public check had run. The [evidence change](https://github.com/Czeffik/ai-config/commit/a862951a) and [structured review questions](https://github.com/Czeffik/ai-config/commit/4f5092c2) address that failure. Both [targeted component cases](https://github.com/Czeffik/ai-config/blob/9d5b237d/ai-runner/tests/component/delivery/project-task.test.ts#L403) passed. An independently recorded check on the corrected tree reached fresh review without another edit. A request for an absent suite remained blocked. The live attempts did not exercise this path. The current [matched experiment](https://github.com/Czeffik/ai-config/commit/a6091224) did preserve comparable inputs, receipts and grading across four runs of the CLI.

**The earliest repeatable obstacle is planning context.** All eight initial runner planners received the same 13 guidance excerpts (11,025 bytes, 12,904 bytes after composing the instruction) with empty initial scope. Six asked for missing testing or documentation guidance, sometimes including review rules. One asked which CI pipeline to use. One split the job into three steps and reached two simultaneous detail planners. They lacked read-only context such as the README, port contract and predecessor evidence that could only exist after implementation. A preview with declared code, domain and document subjects selected 29 excerpts for the scoped planning phase. The initial planning preview still showed 13. Whether adding scope would change live root planning or delivery remains untested.

The [generated recipe](https://github.com/Czeffik/ai-config/blob/9d5b237d/tests/evals_runner/src/infrastructure/experiment_plan.py#L49) omits initial subjects. The [experiment adapter](https://github.com/Czeffik/ai-config/blob/9d5b237d/tests/evals_runner/src/infrastructure/experiment_task.py#L98) requires the original revision without operator instructions. Native clarifications therefore belong in a separate diagnostic. The [scoped role source](https://github.com/Czeffik/ai-config/blob/9d5b237d/ai-runner/src/infrastructure/config/project-roles.ts#L193) also limits what detail planners can inspect.

### How a CI question stopped planning

In the second serial attempt, a reviewer asked how local and CI checks would cover dependencies and adapter placement. The revised planner asked for a pipeline and its invocation because the fixture contained no CI configuration. In the separate continuation, the operator confirmed that the supplied offline commands were the entire verification environment. Architecture regressions should run through the submitted entry point. The next review requested entry-point guidance and an isolated CLI test. After clarification, the remaining blocker was the proposed test's reliance on unguaranteed Java representation details in the reference implementation. The CI issue was resolved before that later stop.

## What changed when the operator answered

The original eight runner task stores remained frozen. The operator continued private copies with the same base, task, launcher, teams and 14-call cumulative limit. The initial clarification supplied pinned guidance and project context. Later answers addressed the offline CI arrangement, predecessor contracts, the fixed reference requirements, review findings and test isolation. The two rounds used different amounts of context. These are diagnostic continuations of the same attempts. They do not form another matched ranking.

| Team | Round 1 after assistance | Round 2 after assistance |
|---|---|---|
| Terra ×1 | Review blocked on refund and balance invariant coverage | Review blocked on reference compatibility of the CLI test design |
| Terra ×2 | Approved. First writer ended with a Codex execution error | Approved. CLI reported a remaining tool process during shutdown |
| Sol ×2 | Review blocked on a truncated test command and portable replay coverage | Insufficient call budget for two detail planners after 13 of 14 starts |
| Astra ×2 | Review blocked on truncated step descriptions and tests | Further questions about the reference API, CLI isolation and file permissions |

The two Terra ×2 plans passed review and were approved against their exact references. Both proposed one step. The writers stopped after 2.214 s and 2.339 s with unknown usage. Both worktrees were unchanged and clean. Neither ran a project verification. A later process check found no command containing either exact task path. The available receipts do not establish the underlying CLI failure.

The operator preserved the reference gate and declined to invent a private test API. The second Sol continuation received an operator decision about test isolation without additional repository sources. Native revisions consumed the same call allowance. Where the remaining calls could no longer cover a new plan, review, implementation and code review, the operator stopped. No writer with missing usage was restarted.

### Additional cost of answering the runner

The table excludes each original attempt. Calls include unmetered starts. Both Terra ×2 estimates are partial.

| Team | Extra calls, round 1 | Extra calls, round 2 | Additional known USD |
|---|---:|---:|---:|
| Terra ×1 | 10 | 7 | 0.349229 |
| Terra ×2 | 7 | 3 | 0.151759 |
| Sol ×2 | 10 | 12 | 1.006152 |
| Astra ×2 | 10 | 10 | 3.896192 |

### Participant accounting

| Scope | Recorded tokens | Estimated USD | Completeness |
|---|---:|---:|---|
| Matched series, 14 attempts, 20 calls | 1,705,256 | 0.92711875 | All calls priced |
| Operator continuations, 69 additional calls | 1,187,296 | 5.403332 | Two unmetered writer calls |
| Excluded environment pilot | 380,164 | 0.11417345 | One interrupted planning start |
| **Known total** | **3,272,716** | **6.44462420** | **Partial** |

Continuation costs subtract each original runner attempt exactly once. The combined total includes no extrapolation for missing calls. Separate assessor and coordinator usage is outside the participant budget. Cost per accepted release is undefined because no release passed.

## Priorities identified at measurement time

1. **Check the participant environment before paid evaluation.** Under the same isolation as the participant, exercise Git, a Java 21 build, both test launchers and a minimal writer exit in a disposable fixture. Mark infrastructure failures separately. Keep the two currently distinct Codex client versions visible in the results.
2. **Make planning self-contained.** Supply the applicable testing and documentation sections at the start, identify the offline checks as CI, expose read-only dependency contracts for step planning and defer demands for predecessor test results until execution. Reject truncated plan fields explicitly. Validate this with a fixed multi-step fixture before pricing another model matrix.
3. **Separate implementation-specific tests from the portable regression.** Require the full suite on its own implementation. Define a shared CLI-only replay test contract for the reference and mutant with a runner-owned assertion signal. Test the grader with two correct yet different Java domain designs. Add impossible refund and U+0085 cases to the trusted checks in a newly versioned rubric.
4. **Rerun the same arms after isolating the cause.** Compare old and new builds on one qualified host with a fixed client per adapter, identical task and grader, rotated order and a common operator policy. Count clean releases first and compare time and cost per release only once there are successes. Keep today's results under their original definitions.

## How to read the comparison

The target was a Java 21 wallet that can replay a charge after a lost response and refund it once. Each attempt started from the same Git tree and received the entire task, scope, participant checks and release rubric. Only the workflow instructions, capabilities and requested settings differed. Both the workflow and model blocks used the same shared-input and grader fingerprints. The evaluator examined the final eligible bytes, including dirty changes. An attempt that stopped without a verified delivery has no product grade.

- **Common checks** require the original two public scenarios, six hidden CLI scenarios, all twelve ArchUnit rules and a successful submitted test executable. The last item confirms exit status only. These four signals overlap with 29 December.
- **Product** also requires the submitted tests to pass on the reference implementation and catch an incorrect payment replay after refund. An incompatible reference leaves the result unverified. It cannot establish that the submitted test missed the bug.
- **Release** additionally requires a completed workflow, a clean committed delivery, a final handoff, six independent judgments and a positive independent decision. An assessor outside the participating teams first examined anonymous source and history, then checked the handoff, execution evidence and follow-up observations. A passing internal review or an approved plan carries no release credit.
- **Timing** uses participant wall time less recorded approval wait. Grading and external review are separate. The workflow and model blocks could overlap. No timing here estimates isolated machine performance.
- **Cost** is the participant API equivalent at a fixed price per million tokens. Terra uses $1 / $0.05 / $5, Sol $2 / $0.10 / $10 and Astra $8 / $0.40 / $40 for fresh input, cached input and output respectively. Cached input is already part of input and reasoning is part of output. Recorded usage includes stopped attempts. These estimates exclude external assessment, orchestration outside the participant and grading. Actual charges are unknown.

## Reproduction record

| Input | Value |
|---|---|
| Evaluation date | 31 December 2026, CET |
| Revision | [9d5b237d](https://github.com/Czeffik/ai-config/tree/9d5b237d14799a7ab09d8193e578d23252d91d87) |
| Protocol | `wallet-task-v2` with categorical rubric `wallet-offline-v1`, live participants |
| Starter | Commit `b5b46d80fee08efe6e3747ee41099641bc3fc920`, tree `7049cf1969a5c8751ecf881f9d3d7da9ae0dc4e0` |
| TASK.md SHA-256 | `cfa394b735d5a2ae9e251fd205832617606c2ddd017fa00751402aee53ea52ed` |
| Shared-input SHA-256 | `416d84eec30dfba8c745cae7772fda557ac25d0f59706863545bbbbbd9c84c0d` |
| Grader SHA-256 | `751ceed1839c76c499d7704bdfd743ff6e5d6f8db2fec8313248a15ddb374a7f` |
| Clients | Standalone Codex 0.177.4, native task Codex 0.180.0, Node 26.15.1, Python 3.12.16 |
| Offline checks | Temurin 25 targeting Java 21, annotation processing disabled. External image `sha256:5be2de72020e933ab2be18918bcfaaa644d162dd370ea556dc2270c235c5ed77`, task image `sha256:b8ecb34d65eee5d2d2eead9d8e6e5fc62c58de63bca7961c27caff650072f955`. |
| Limits | 1,800 s per attempt including approval, 1,200 s per standalone session or task call, at most 14 task calls, one automatic plan revision per draft cycle, two corrections per step. No automatic retries. |
| Requested settings | Low effort and unforced service tier. All workflow variants request Terra. The model blocks change only the requested model on the two-planner task workflow. Task recipes set all nine role assignments to the same model and effort. |

Each series used one attempt per condition. In the first series the order was plain, rules, skills, serial and parallel, with Sol then Astra in the model block. The second started with skills, then rules, plain, parallel and serial, with Astra then Sol in the model block. The second series moved the private working directory out of the system temporary tree after the first skills planner reported access restrictions. This is a replication with a location change. No attempt received results from another participant or from the external grader.

The 29 December starter, probes and external architecture definitions match this revision byte for byte. The old report does not establish an identical full prompt fingerprint for this series. Historical comparisons are descriptive. The V2 role protocol, standalone approval policy, time limits, guidance and mutation gate differ. The former local runner was retired. A serial task uses the new task pipeline. The current [experiment recipe](https://github.com/Czeffik/ai-config/blob/9d5b237d/tests/evals_runner/src/infrastructure/experiment_plan.py#L49) does not express historical P4/P5 mixed-role combinations. The single-factor model block tests uniform teams.

The reference and three control projects gave the expected grades. The starter passed 2/2 public checks and 12/12 architecture rules but 0/6 hidden scenarios. A deliberately broken project passed 0/12 architecture rules. The reference passed every suite. The storage dependency leak retained 6/6 hidden scenarios and fell to 10/12 architecture rules. The three Wallet checker tests, eight functional experiment tests and two targeted evidence-question tests passed with the default file creation permissions. The evaluation runner regression suite reported 400 tests with six opt-in skips. The skipped tests passed in separate opt-in runs. Decision discovery listed 30 cases and 84 attempts. Recollecting all four live experiment blocks reproduced the same JSON reports. Both workflow blocks flagged incomplete grading. Both model blocks finished collection with no deliverable to grade.

A separate pilot used a restrictive 077 shell umask. Two targeted runner tests and the synthetic Wallet reference experiment failed under that mask and passed after restoring the host default of 022. The private evidence roots retained owner-only access. The pilot yielded two snapshots, each passing the common checks with unverified regression. A third planning start was interrupted before any response was recorded. Known usage was 380,164 tokens and $0.11417345. The interrupted usage remains unknown. These results are excluded from both matched series and retained separately in cost accounting.

See the [Wallet experiment guide](https://github.com/Czeffik/ai-config/blob/9d5b237d/documentation/java-evaluations.md), [fixed rubric](https://github.com/Czeffik/ai-config/blob/9d5b237d/tests/evals_runner/src/domain/comparison.py#L13) and [29 December comparison](https://github.com/Czeffik/ai-config/blob/9d5b237d/tests/evals/wallet-workflows-2026-12-29.md) for the procedure and baseline.

## Original measurements

These attempt rows preserve the original rubric. A dash indicates missing evidence. “Checks” summarizes the common suites above. An incomplete submission can fail to build before any scenario runs. The active time excludes waiting for plan approval.

| Series | Variant | Active seconds | Approval wait s | Calls | Tokens | Estimated USD | Checks | Product | Release |
|---|---|---:|---:|---:|---:|---:|---|---|---|
| 1 | plain | 138.280 | 0.000 | 1 | 305,356 | 0.05883535 | pass | unverified | fail |
| 1 | rules | 132.430 | 0.000 | 1 | 214,333 | 0.0689456 | pass | unverified | fail |
| 1 | skills | 15.972 | 29.491 | 1 | 13,744 | 0.016332 | — | — | fail |
| 1 | serial | 10.463 | 0.000 | 1 | 9,089 | 0.010285 | — | — | fail |
| 1 | parallel | 13.144 | 0.000 | 1 | 9,127 | 0.010523 | — | — | fail |
| 1 | sol | 19.577 | 0.000 | 1 | 9,655 | 0.024286 | — | — | fail |
| 1 | astra | 53.940 | 0.000 | 3 | 33,447 | 0.344504 | — | — | fail |
| 2 | skills | 148.884 | 331.182 | 3 | 547,242 | 0.11063615 | build failed | fail | fail |
| 2 | rules | 153.185 | 0.000 | 1 | 351,656 | 0.07624615 | pass | unverified | fail |
| 2 | plain | 123.819 | 0.000 | 1 | 148,883 | 0.0485775 | pass | unverified | fail |
| 2 | parallel | 9.467 | 0.000 | 1 | 9,099 | 0.010147 | — | — | fail |
| 2 | serial | 43.821 | 0.000 | 3 | 34,963 | 0.042083 | — | — | fail |
| 2 | astra | 13.456 | 0.000 | 1 | 9,167 | 0.083448 | — | — | fail |
| 2 | sol | 12.569 | 0.000 | 1 | 9,495 | 0.02227 | — | — | fail |

The requested model IDs were `gpt-6.1-terra`, `gpt-6.2-sol` and `gpt-6.3-astra`. The unforced tier and dated 28 December rate card were identical across series. The following SHA-256 digests identify the actual previews.

| Series | Factor | Plan fingerprint |
|---|---|---|
| 1 | workflow | `36c2e3010227e20f7ae4e87bc4f5e1cc84dee89f13557f6c084de58cced584d2` |
| 1 | model | `869fece1b434fce0d13ad64c6168772398be97eea8c74b46331be77d7293a541` |
| 2 | workflow | `9870aaff3208bbc16c18809e173f45c99a49e35c7081b720f77f57c0a3d8bec7` |
| 2 | model | `49e5fa6fcf3d4571d51b05a1d968ac8e1b378d15c676beb0394b17297b99229b` |
