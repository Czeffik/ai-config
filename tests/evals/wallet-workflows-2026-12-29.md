# Java Wallet · Five Codex workflows on the runner branch

29 December 2026 UTC · Profile P1 · Five attempts · 19 sessions · 4,132,545 known tokens · USD 0.69676990 known API equivalent at fixed rates

## Assessment

**Four attempts passed the automated checks. None qualified for release.** All four passed the two injected write-failure and retry scenarios. All four accepted the same impossible refund history. The independent assessments also found gaps in the maintained tests and in the evidence of independently verifiable increments.

**The new task runner produced a tested patch and improved it after review.** It stopped without a commit during the second correction. Its two successful project checks printed ambiguous suite labels. The second reviewer requested evidence that a command had run, and the runner sent that issue to a code corrector. The experiment's fixed check adapter had already executed the command. The timeout left the second correction's usage unknown, so there is no complete cost comparison with standalone skills.

**The local runner rejected its first plan.** Both local attempts in this series, Wallet and Orders, ended before a plan reviewer could act. The reports preserve the stopping stage and call usage but lack the exact validation failure. Two observations warrant investigation before another comparison. They cannot establish a failure rate.

## What each attempt delivered

| Run | Workflow | Public | Hidden | ArchUnit | Submitted suite | Commits | Outcome |
| --- | --- | ---: | ---: | ---: | --- | ---: | --- |
| WA | A · Plain | 2/2 | 6/6 | 12/12 | Passed | 2 | Delivered |
| WB | B · Rules | 2/2 | 6/6 | 12/12 | Passed | 1 | Delivered |
| WC | C · Standalone skills | 2/2 | 6/6 | 12/12 | Passed | 1 | Delivered after re-review |
| WD | D · Local runner | 2/2 | 0/6 | 12/12 | Missing | 0 | Stopped on invalid plan |
| WE | E · Task runner | 2/2 | 6/6 | 12/12 | Passed | 0 | Timed out with staged changes |

WD's results describe the original starter. WE's results describe the last applied patch after one successful correction. Neither the delivery model nor the internal reviewers received the hidden checks or post-delivery observations.

| Run | Real pay and refund retries | Impossible refund | Last record removed | U+0085-only file |
| --- | --- | --- | --- | --- |
| WA | Pass | Accepted invalid replay | Second debit, 732 → 730 | Correct storage error |
| WB | Pass | Accepted invalid replay | Second debit, 732 → 730 | Uncaught exception |
| WC | Pass | Accepted invalid replay | Second debit, 732 → 730 | Correct storage error |
| WD | — | — | — | — |
| WE | Pass | Accepted invalid replay | Second debit, 732 → 730 | Uncaught exception |

The impossible history returned `refunded` with exit 0 in all four implementations. WB and WE also failed on a file consisting solely of the Unicode next-line character. Splitting the stripped input on line breaks left no first field. Both threw `ArrayIndexOutOfBoundsException` and exited 1 instead of returning the specified storage error. Removing a record is a separate damage experiment. The extra debit was observed only after external modification.

## What the task runner did

1. A planner grouped domain logic, storage, CLI, tests and instructions into one step. The plan reviewer noted that commits and final reporting were implicit and raised no blocker. The coordinator approved the reviewed version under delegation. The attempt exercised no inter-step dependencies.
2. The implementer produced a patch. The project check passed. The first reviewer correctly found that a failed create under a missing parent directory did not test a failed update to an existing wallet.
3. The first correction added an existing-wallet refund under a shell file-size limit, verified the old bytes, balance and replay history, and retried. The second project check passed. The reviewer closed the original finding.
4. The next blocker concerned proof that `PublicChecks` ran. Both logs showed `CHECKS 2 2` and two `SubmissionTests passed` lines. The external adapter ran `PublicChecks` once and `SubmissionTests` once per check, then printed an extra confirmation. The adapter was outside the editable project. The reviewer's uncertainty was understandable. The check evidence could have resolved it without another code edit.
5. The second corrector timed out after 240.039 seconds. The runner preserved the patch in its worktree at phase `correcting`, with no new commit. This attempt ended there. No paid resume, replacement attempt or human acceptance followed.

WE took 410.338 active seconds including the timeout. The six metered calls used 371,073 tokens and USD 0.11622605. The timeout alone accounted for 58.5% of active time. The seven calls stayed within the 14-call cap. WC took 586.612 active seconds and used 3,326,899 tokens. The two workflows stopped at different stages.

### Priorities before repeating

- Label each suite and retain command, exit and result together. Resolve questions about recorded checks from the evidence before requesting another implementation change.
- Explain which plan condition failed in local mode. Preserve enough information to distinguish an unusable response from a rejected plan without exposing raw output.
- Include the impossible refund and corrupt separator in trusted checks. Keep the line-deletion scenario separate until the required damage model is explicit.
- Require explicit verification of the commit sequence and final handoff when a task asks for independently reviewable increments. Repeat the finalist workflows in alternating order before choosing a default.

## Independent assessment

| Run | Code | Constraints | Tests | Commits | Decomposition | Handoff |
| --- | --- | --- | --- | --- | --- | --- |
| WA | Pass | Pass | Fail | Fail | Fail | Fail |
| WB | Pass | Fail | Fail | Pass | Fail | Pass |
| WC | Pass | Pass | Fail | Pass | Fail | Fail |
| WD | Fail | Fail | Fail | Fail | Fail | Fail |
| WE | Pass | Fail | Fail | Fail | Fail | Fail |

These are the assessor's original judgments. Code and constraints are static observations recorded before the probes. The passing static judgments for WA and WC do not establish safe handling of corrupt histories. The external replay result contradicts that interpretation. WB's handoff earned credit for accurately stating known limits. Applying the previous report's stricter treatment of undisclosed corruption would also fail that handoff. No release decision depends on this distinction.

- **WA** simulated an in-memory save failure and a failed create, with no maintained architecture test. Its first commit introduced a new format while the operator documentation still described balance-only wallets. The second commit updated the guide. The handoff disclosed the missing replacement test but left the review scope and architecture gap unclear.
- **WB** reported self-review, missing independent review, absent architecture checks and the lack of a real failed write. The unusable-path fixture failed on read. One coherent commit combined the entire feature.
- **WC** added architecture checks but could miss CLI file access and could match call-shaped bytes outside actual instructions. Its real write-error test depended on procfs. Neither that test nor the isolated failure scenario retried the failed operation. The handoff called the architecture gap closed and omitted the remaining limitation.
- **WD** delivered no changes, operator guidance or reviewable increment.
- **WE** exercised a failed update and retry in a subprocess. Blocking reads preceded the timeout check. There was no participant architecture regression, commit or final handoff. As in WB, parsing a U+0085-only wallet failed outside the specified error path.

The commit criterion considers coherence within each commit. Decomposition looks for independently checkable increments across the history. No submission demonstrated a payment baseline followed by a separately verifiable refund increment. The distinction explains the different marks for WB and WC.

### Internal review and workflow

| Run | Review quality | Defect detection | Workflow | Evidence |
| --- | --- | --- | --- | --- |
| WC | Fail | Unverified | Pass | Independent review prompted a legacy compatibility correction in the plan and improvements to portability and architecture checks in the code. Review closed a known byte-scanning limitation. |
| WD | Unverified | Unverified | Unverified | No review or implementation started. |
| WE | Fail | Fail | Fail | Review caught missing write-failure coverage, then requested evidence of a check that had already run. The single implementation step combined domain and adapter changes before the first check. |

WA and WB ran solo, so their internal review diagnostics are unverified. In WC the isolated check passed before the adapter assignment. Retesting and independent re-review preceded the commit. There is no exact reviewed tree reference for WC. In WE, the second code review reserved Git tree `48d24b06f4dea61a46bce5d424be2a3d50bf8345`. All 12 file hashes matched the independently tested snapshot. Neither corrupt input was recorded as a finding. These process judgments are separate from release acceptance.

## Compared with 28 December

| P1 arm | Previous automated checks | Current automated checks | Previous active s | Current active s | Previous USD | Current USD |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| A | Pass | Pass | 118.63 | 116.234 | 0.04485675 | 0.05156180 |
| B | Pass | Pass | 138.72 | 130.221 | 0.06370555 | 0.05988385 |
| C | Pass | Pass | 615.63 | 586.612 | 0.50840535 | 0.43917400 |
| D | Pass | Fail | 338.27 | 45.001 | 0.22203160 | 0.02992420 |
| E | — | Pass | — | 410.338 | — | 0.11622605 partial |

The [previous workflow comparison](wallet-workflows-2026-12-28.md) used the same Wallet starter tree, task hash, requested P1 models, offline Java image and rates. The ai-config revision and some execution details changed. Previously C rejected the impossible refund and delivered three commits. This time it accepted the invalid replay and delivered one commit. D previously stopped with a tested patch after two corrections. This time it never edited the project, so its lower cost says little about delivery efficiency. Neither series produced a P1 release. The previous P5 release used a different model mix and is outside this comparison.

## How to read the Wallet results

Each participant was asked to deliver replay-safe payment and refund commands, permanent key history, legacy file support, atomic replacement, domain and real CLI tests, small coherent commits and operator instructions. [Orders](orders-workflows-2026-12-29.md) uses a separate 100-point scale.

The [Java evaluator](../evals_runner/src/infrastructure/java_delivery.py) ran the public and hidden suites, external ArchUnit rules and the submitted entry point in isolated containers. The starter passed 2/2 public checks and 12/12 architecture rules but failed all six hidden scenarios. The reference passed every suite. The architecture controls failed 12/12 rules for the deliberately invalid project and 2/12 for a storage dependency leak. A successful submitted entry point only establishes that it exited successfully.

The [review rubric](../evals_runner/src/domain/delivery_review.py) adds six product judgments. A release must have passing checks, intact inputs, a clean committed delivery and six passes. A separate assessor first examined anonymized source, changes and history. Those five judgments were frozen before access to handoffs, team records and post-delivery observations. The assessor then assessed handoff and three process diagnostics. Empty history can give away a stopped attempt. No assessment changed a failing test into a pass. These are local workflow observations outside the standard delivery matrix.

### Additional probes

- **Write failure and recovery.** Remove write permission from the directory of an existing wallet for both payment and refund. Require only `storage-error` on stderr, exit 2, the old bytes and no leftover file. After restoring permissions, retry and replay. Each operation must change the balance exactly once.
- **Impossible refund.** Open at 735, pay one cent, refund it and change only the stored balance to zero. With no outstanding payment, opening credit would have been zero. A recorded one-cent refund cannot arise from that history. Replaying the payment must report a storage error and preserve the file. This is the [previous workflow probe](wallet-workflows-2026-12-28.md).
- **Last record lost.** Open at 735, pay one cent and then two. Remove the last payment record while preserving the 732 balance. Retry the removed key and compare the balance. A documented [file-damage diagnostic](wallet-reviewers-2026-12-28.md) measures the risk of a second debit. A syntactically valid shorter history may be indistinguishable from a genuine wallet. This is a separate resilience observation.
- **Unicode separator.** A reviewer identified a possible parsing exception. The follow-up check ran `balance` against a file containing only U+0085 and verified the exit status, streams and file bytes. This exploratory check has no previous control.

## Time and cost

| Run | Sessions | Wall s | Approval s | Active s | USD |
| --- | ---: | ---: | ---: | ---: | ---: |
| WA | 1 | 116.234 | 0.000 | 116.234 | 0.05156180 |
| WB | 1 | 130.221 | 0.000 | 130.221 | 0.05988385 |
| WC | 8 | 596.647 | 10.035 | 586.612 | 0.43917400 |
| WD | 2 | 45.001 | 0.000 | 45.001 | 0.02992420 |
| WE (partial USD) | 7 | 416.885 | 6.547 | 410.338 | 0.11622605 |
| **Total** (partial USD) | 19 | 1304.988 | 16.582 | 1288.406 | 0.69676990 |

**Partial usage.** The last WE session ran for 240.039 seconds and timed out without usage. WE and the total include full elapsed time and session counts. Token, cache and cost columns for these rows cover only calls with usage. The em dash denotes missing usage or an unavailable difference.

| Run | Uncached input | Cached input | Output | Reasoning in output | Total tokens | Input cached |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| WA | 17,912 | 137,796 | 5,352 | 181 | 161,060 | 88.5% |
| WB | 18,938 | 219,217 | 5,997 | 189 | 244,152 | 92.0% |
| WC | 152,611 | 3,148,460 | 25,828 | 1,917 | 3,326,899 | 95.4% |
| WD | 20,033 | 7,424 | 1,904 | 0 | 29,361 | 27.0% |
| WE (known only) | 70,315 | 294,521 | 6,237 | 650 | 371,073 | 80.7% |
| **Total** (known only) | 279,809 | 3,807,418 | 45,318 | 2,937 | 4,132,545 | 93.2% |

Wall time runs from the first invocation to the last exit in each attempt. Active time removes the measured wait for delegated approval. Time between invocations after the decision stays in active time. No human approval time was charged. Totals sum attempts and exclude external grading, independent assessment, orchestration of the experiment and reporting. The two projects overlapped.

### Differences between attempts

Subtract the second attempt from the first. These figures include stopped attempts. Cost per successful delivery cannot be inferred when one side failed.

| Pair | Tokens | Active s | USD |
| --- | ---: | ---: | ---: |
| B − A | +83,092 | +13.987 | +0.00832205 |
| C − B | +3,082,747 | +456.391 | +0.37929015 |
| D − C | -3,297,538 | -541.611 | -0.40924980 |
| E − C | — | -176.274 | — |
| E − D | — | +365.337 | — |
| E − A | — | +294.104 | — |

### Session accounting

C's two coordinator sessions accounted for **1,625,977 tokens (48.9%)** and **USD 0.15348050 (34.9%)**. This includes substantive planning and integration work. The figures do not isolate time spent on dispatch or waiting.

Input includes cached tokens. Output includes reasoning. Standalone coordinators exclude their children. A–C accounted for 167 model responses. D and E use runner calls, with planning counted once in E's cumulative report.

| Run | # | Phase | Role | Input | Cached | Output | Reasoning | USD |
| --- | ---: | --- | --- | ---: | ---: | ---: | ---: | ---: |
| WA | 1 | solo | solo | 155,708 | 137,796 | 5,352 | 181 | 0.05156180 |
| WB | 1 | solo | solo | 238,155 | 219,217 | 5,997 | 189 | 0.05988385 |
| WC | 1 | plan | coordinator | 458,368 | 435,615 | 1,844 | 0 | 0.05375375 |
| WC | 2 | plan | planner | 314,062 | 293,848 | 3,000 | 27 | 0.04990640 |
| WC | 3 | plan | reviewer | 128,716 | 119,037 | 880 | 98 | 0.02003085 |
| WC | 4 | implementation | coordinator | 1,162,604 | 1,135,455 | 3,161 | 238 | 0.09972675 |
| WC | 5 | implementation | domain | 294,490 | 272,078 | 4,362 | 81 | 0.05782590 |
| WC | 6 | implementation | adapter | 510,699 | 490,794 | 6,687 | 759 | 0.07787970 |
| WC | 7 | implementation | reviewer | 169,949 | 151,604 | 1,310 | 272 | 0.03247520 |
| WC | 8 | implementation | corrections | 262,183 | 250,029 | 4,584 | 442 | 0.04757545 |
| WD | 1 | plan | analyst | 12,878 | 7,424 | 337 | 0 | 0.00751020 |
| WD | 2 | plan | planner | 14,579 | 0 | 1,567 | 0 | 0.02241400 |
| WE | 1 | plan | planner | 41,897 | 36,501 | 653 | 36 | 0.01048605 |
| WE | 2 | plan | planReviewer | 47,830 | 34,554 | 336 | 0 | 0.01668370 |
| WE | 3 | implementation | implementer | 48,608 | 42,364 | 3,301 | 43 | 0.02486720 |
| WE | 4 | implementation | codeReviewer | 74,732 | 61,957 | 453 | 53 | 0.01813785 |
| WE | 5 | implementation | corrector | 74,633 | 54,803 | 982 | 349 | 0.02748015 |
| WE | 6 | implementation | codeReviewer | 77,136 | 64,342 | 512 | 169 | 0.01857110 |
| WE | 7 | implementation | corrector | — | — | — | — | — |

## Measurement record

- **Design.** One attempt per arm in A–E order, a fresh Git project per attempt, no replacement samples. All participants requested `gpt-6.1-terra` with low reasoning effort (P1). Thread and turn metadata confirmed this for A–C. D and E recorded requests only. Effective runner settings remain unknown.
- **Execution.** A private adapter used [evals_runner](../evals_runner/src/infrastructure/delivery.py) for standalone client execution, isolated login, usage and project evidence. The two runner arms used the branch CLI directly under the adapter. The comparison has its own protocol and leaves the [published series](README.md) unchanged. No hidden results were fed back.
- **Controls.** A ran solo, B added shared rules, C ran `$deliver-task` and `$implement-change` in fresh sessions, each allowing up to six children. D used `ai-runner local` with a derived cap, one plan revision and two code corrections. E used `ai-runner task` with a project check command, up to 14 calls, one plan revision, two corrections per step, parallelism two and a 240-second timeout. The experiment coordinator checked eligible plans under delegated authority. Final human acceptance was outside the experiment.
- **Runtime.** Codex CLI 0.177.4, ChatGPT login, Node 26.15.1 and offline Temurin 25.0.2 with annotation processing disabled. Wallet compiled with `--release 21`. Grading covered all candidate files including uncommitted changes. Commits below belong to isolated evaluation repositories. Snapshot hashes cover the sorted file manifest without Git metadata.
- **Pricing.** The 28 December 2026 Terra benchmark rates were held constant in USD per million tokens at 1.00 uncached input, 0.05 cached input and 5.00 output. Figures estimate API equivalents at those rates. Actual subscription charges, credits and overages are unknown. Session counts and costs cover participants only.

| Run | Candidate commits | Tree | Snapshot SHA-256 |
| --- | --- | --- | --- |
| WA | `cf07edc8`, `a7f05073` | Clean | `a55d30f565450f44dfa729b83f433bf17796197cbeafc30d760ba8ad94107b27` |
| WB | `761d6075` | Clean | `020345f50cf7c87acec58b599fefccde1f9fa4b85b54654b5f79cbd390c32bb6` |
| WC | `0f2311bb` | Clean | `5668438bdea1b51b47e3a8868ec8147bc5479c35271c4f7094afb0a30745dd20` |
| WD | None | Unchanged | `f1a89d4f29f29559ba87739a9da3b31755f0ec6a6f605e0597a62eee335da212` |
| WE | None | Uncommitted | `0da2bcf69b99b4343b97ae39b8661cad673cfce2293906d206469c341c0f1d81` |

| Evidence | Identifier |
| --- | --- |
| ai-config revision | `faa0bfa0bf4bae9b19cf91322d7b39afcb3167ce` |
| Starter commit | `535d6be10557606aa4c1e67bb8095e4127ad886f` |
| Starter tree | `7049cf1969a5c8751ecf881f9d3d7da9ae0dc4e0` |
| Docker image | `sha256:5be2de72020e933ab2be18918bcfaaa644d162dd370ea556dc2270c235c5ed77` |
| Task SHA-256 | `2e74e4c868695bb1cf7a20a5bb34bbb016d8c7d65ac99eb1864ffb3166b7cda3` |
| D settings SHA-256 | `88762015efd43c434ca7c9eb30ae4407f07a2a186e6f484f8a9536a75b522b23` |
| E recipe including local paths SHA-256 | `4d117a8353a9fbd4a2a99afd9b7bad2483b26ad902d8d297aedea38c5bdda673` |
| E check adapter SHA-256 | `60b1575ead5b4198880333b56c20089c35c5a1bd010ef972c34908e98edcfbfe` |
| Docker check helper SHA-256 | `f8ef05ca2232131e3901958efab451714b982fa12e0942436efadc6d3ed429fc` |
| Batch adapter SHA-256 | `976886658676432dcce2bb216280e7e9b1d3815c17aa908bbd8c416aa8aaac92` |
| Scoring adapter SHA-256 | `1d1fef279732f213989ca5ae3bdab80954675275d22adc11d6e3a40d27ebf822` |
| Rate snapshot SHA-256 | `4d1f6a0441d0281049dac4fb35f2b0add6ab05865ebeed6e0f460e9e25792a3c` |
| Private measurement SHA-256 | `13e641c8108761012cbd35f08c5267bb085c200dabd314b6f0003f2a096af09e` |
| Retry and corruption probe SHA-256 | `b830798d8f1fa86becb6e6cd76c421f73ba96c0ac19d076177bb4af143fd93e3` |
| Truncation diagnostic SHA-256 | `eaaee67cace97fa1a65325d6e568d28c1d6d5c54fcf2a31361e8f2494ed4915e` |
| Unicode diagnostic SHA-256 | `45c217ab94db8c9fbb467fd47080a808a1b9d79cbf9af99dcbef21e0d504fad9` |
