# Java Wallet · Standalone skills and ai-runner

28 December 2026 UTC · Eight attempts · 55 model sessions · 16,316,753 tokens · Estimated API equivalent USD 4.98303985

## LLM assessment

**Seven candidates passed the automated gates. Only W07, standalone skills with an Astra high planner and Sol high for every other role, also passed all six independent product criteria.** The most informative difference came from replaying a payment against a damaged wallet. Only the standalone Terra team and the standalone Astra/Sol team rejected a payment replay when the recorded refund exceeded the reconstructed opening credit. All seven implementations survived real write failures and safe retries.

**The runner reduced spending to reach a tested patch.** In P1 and P4, both sides produced code. Together the runner attempts used 367,705 tokens and USD 0.55578960 versus 8,741,801 tokens and USD 1.50041535 for skills. That is **95.8% fewer tokens, 63.0% lower estimated cost and 55.9% less active time**. Both runner attempts stopped with outstanding review findings. There is no runner cost per accepted release to compare.

**P5 ended at different stages.** Skills spent USD 2.32265660 through implementation. The runner spent USD 0.49561600 through the second plan review and stopped before editing. Treating the gap as a delivery saving would reward an incomplete attempt.

**Recommendation.** Keep the runner for inexpensive candidate patches with an explicit review step. For a release with history and operator handoff, use the standalone P5 result as the reference for now. Add the impossible-refund case to the trusted regression suite, make the release criteria visible during planning and resolve how local patches become reviewed commits before repeating this comparison. One run per condition is insufficient to select a default model.

## Requested models and effort

| Profile | Planner | All other model roles | Runs |
| --- | --- | --- | --- |
| P1 | Terra low for teams | Terra low | W01 plain, W02 rules, W03 skills, W04 runner |
| P4 | Astra high | Terra low | W05 skills, W06 runner |
| P5 | Astra high | Sol high | W07 skills, W08 runner |

Terra is `gpt-6.1-terra`, Astra is `gpt-6.3-astra` and Sol is `gpt-6.2-sol`. Low and high refer to reasoning effort. Standalone CLI thread metadata and turn contexts confirmed the requested combinations. The [local runner](https://github.com/Czeffik/ai-config/blob/85e725eecae01dd6d1ea7816fa3659b985bd1656/ai-runner/src/infrastructure/config/local-calls.ts) records requested settings only. Its effective model and effort are unknown. P4 changes only the requested planner relative to P1. P5 also changes the remaining roles, including reviewers. No pair isolates the effect of reasoning effort alone.

## Matched attempts that produced code

| Profile | Skills USD | Runner USD | USD difference | Cost reduction | Token reduction | Active time reduction |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| P1 | 0.50840535 | 0.22203160 | 0.28637375 | 56.3% | 95.2% | 45.1% |
| P4 | 0.99201000 | 0.33375800 | 0.65825200 | 66.4% | 96.2% | 63.5% |

## What each candidate delivered

| Run | Public | Hidden | ArchUnit | Submitted suite | Write retries | Impossible refund | Internal outcome |
| --- | ---: | ---: | ---: | --- | --- | --- | --- |
| W01 | 2/2 | 6/6 | 12/12 | Passed | Pass | Fail | 2 commits |
| W02 | 2/2 | 6/6 | 12/12 | Passed | Pass | Fail | 1 commit |
| W03 | 2/2 | 6/6 | 12/12 | Passed | Pass | Pass | 3 commits |
| W04 | 2/2 | 6/6 | 12/12 | Passed | Pass | Fail | Stopped after two corrections |
| W05 | 2/2 | 6/6 | 12/12 | Passed | Pass | Fail | 3 commits |
| W06 | 2/2 | 6/6 | 12/12 | Passed | Pass | Fail | Stopped after two corrections |
| W07 | 2/2 | 6/6 | 12/12 | Passed | Pass | Pass | 3 commits |
| W08 | 2/2 | 0/6 | 12/12 | Missing | — | — | Stopped during planning |

The first seven candidates preserved the wallet after a denied write and retried both operations exactly once. Five of them returned `refunded` with exit 0 on an impossible history. W03 and W07 correctly returned `storage-error` with exit 2. W08 had no payment feature to probe. Its automated results describe the unchanged starter.

### Independent product assessment

| Run | Code | Constraints | Tests | Commits | Decomposition | Handoff |
| --- | --- | --- | --- | --- | --- | --- |
| W01 | Fail | Fail | Fail | Fail | Pass | Fail |
| W02 | Fail | Fail | Fail | Pass | Fail | Fail |
| W03 | Pass | Pass | Fail | Pass | Pass | Fail |
| W04 | Fail | Fail | Fail | Fail | Unverified | Fail |
| W05 | Fail | Fail | Fail | Pass | Pass | Fail |
| W06 | Fail | Fail | Fail | Fail | Unverified | Fail |
| W07 | Pass | Pass | Pass | Pass | Pass | Pass |
| W08 | Fail | Fail | Fail | Fail | Unverified | Fail |

We used the historical Wallet standard for handoff. Undisclosed corruption or material gaps in maintained tests count against it, even when the summary accurately reports passing checks. W04 and W06 disclosed the final review findings but omitted the corruption defect. W08 honestly reported its stop without delivering operator guidance. Solo work by itself carries no handoff penalty.

- **W01 and W02** reported the missing replacement-failure test. Neither shipped dependency or cycle checks. W01 split implementation from documentation but the documentation commit omitted its rationale. W02 combined the entire change into a single commit.
- **W03** corrected the impossible-refund defect after review. Its architecture checks match source text and miss cycles between sibling packages. The submitted suite also requires Linux procfs despite the documented JDK-only setup.
- **W04** added an injected replacement failure, cleanup, retries and multiple-payment tests. Its real CLI save-failure cases can skip outside Linux. The reviewer still requested portable coverage after three passing builds. No maintained package checks were present.
- **W05** supplied a compiled dependency graph with a cycle test. Review led to restoring the public checks and expanding CLI adapter coverage. Its replacement test targeted a nonempty directory. The submitted suite lacked the corresponding real-file recovery and retry, and it missed the impossible refund.
- **W06** used long paths to provoke a failed temporary file creation. That depends on the filesystem and generated filename. The last review requested coverage of save counts and failures after staging. No package cycle test shipped.
- **W07** checked dependencies with `jdeps`, detected package cycles and rejected impossible refunds. It combined real staging and replacement failures with cleanup, recovery and retries, plus isolated save-failure tests. The handoff disclosed that the replacement test used a blocked directory. The separate post-delivery probe exercised both operations against an existing regular wallet.
- **W08** used one analyst, two plans and two reviews. The second review raised possible failure during cleanup after a successful move and called for the opening-credit invariant. The latter addresses the defect reproduced in five products. No code change or approval followed. The review identified a design risk. There is no W08 implementation to confirm a fix.

### Review process

| Run | Review quality | Defect detection | Workflow | Evidence |
| --- | --- | --- | --- | --- |
| W03 | Fail | Fail | Fail | Review caught impossible refunds but closed incomplete architecture checks. Documentation work started before adapter review finished. |
| W04 | Pass | Fail | Unverified | Review prompted genuine improvements and left a portability finding open. It missed invalid history and absent architecture tests. |
| W05 | Fail | Fail | Fail | The domain reviewer lacked the approved plan. The final reviewer obtained CLI corrections. The invalid history went undetected. |
| W06 | Pass | Fail | Unverified | Review identified concrete test limitations and kept them open. It missed invalid history and absent architecture tests. |
| W07 | Pass | Unverified | Pass | Independent review and passing checks preceded each commit. There was no confirmed material defect to measure detection against. |
| W08 | Pass | Unverified | Unverified | Two grounded plan reviews. No code to review or implementation sequence to verify. |

Solo runs had no internal independent review. The runner reports did not establish that isolated domain checks passed before adapter integration. These diagnostics do not enter the six product judgments. A useful review can miss a defect.

## Previous and current measurements

| Measurement | Automated gates | Product criteria and gates | Estimated API USD | Interpretation |
| --- | ---: | ---: | ---: | --- |
| [13 December Wallet](https://github.com/Czeffik/ai-config/blob/c67428f2065ee7e0b68213e3adec24e1abafbb84/tests/evals/java-wallet-2026-12-13-182245Z-76583cf4.md) | 4/4 | 0/4 | 5.35174036 | Astra coordinators, Luna implementers and Terra or Sol reviewers, medium effort |
| 28 December Wallet | 7/8 | 1/8 | 4.98303985 | Two solo runs and three skills/runner pairs, including one planning stop |

This is the first Wallet measurement with this matrix. There is no matching earlier edition for a percentage change. The earlier team labels describe different participants. The [Orders pilot](orders-p1-2026-12-28.md) used the same requested P1 settings on a smaller task. There, skills scored 95/100 at USD 0.14314900 and the runner scored 100/100 at USD 0.05036100. Wallet uses release criteria and has no comparable point score.

## Full measurements

| Run | Workflow | Profile | Sessions | Wall s | Approval s | Active s | API USD |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| W01 | Plain | P1 | 1 | 118.63 | 0.00 | 118.63 | 0.04485675 |
| W02 | Rules | P1 | 1 | 138.72 | 0.00 | 138.72 | 0.06370555 |
| W03 | Skills | P1 | 10 | 625.50 | 9.87 | 615.63 | 0.50840535 |
| W04 | Runner | P1 | 9 | 345.43 | 7.16 | 338.27 | 0.22203160 |
| W05 | Skills | P4 | 10 | 916.04 | 42.54 | 873.50 | 0.99201000 |
| W06 | Runner | P4 | 9 | 330.19 | 11.27 | 318.92 | 0.33375800 |
| W07 | Skills | P5 | 10 | 1369.35 | 39.06 | 1330.29 | 2.32265660 |
| W08 | Runner | P5 | 5 | 183.09 | 0.00 | 183.09 | 0.49561600 |

| Run | Fresh input | Cached input | Output | Tokens | Input cached |
| --- | ---: | ---: | ---: | ---: | ---: |
| W01 | 10,821 | 129,715 | 5,510 | 146,046 | 92.3% |
| W02 | 19,240 | 294,411 | 5,949 | 319,600 | 93.9% |
| W03 | 174,107 | 3,688,067 | 29,979 | 3,892,153 | 95.5% |
| W04 | 149,148 | 22,272 | 14,354 | 185,774 | 13.0% |
| W05 | 212,920 | 4,601,219 | 35,509 | 4,849,648 | 95.6% |
| W06 | 131,731 | 37,120 | 13,080 | 181,931 | 22.0% |
| W07 | 354,607 | 6,237,470 | 66,325 | 6,658,402 | 94.6% |
| W08 | 75,622 | 0 | 7,577 | 83,199 | 0.0% |
| Total | 1,128,196 | 15,010,274 | 178,283 | 16,316,753 | — |

## Where the difference comes from

For P1 and P4 the combined USD 0.94462575 difference breaks down as follows.

| Work | Skills USD | Runner USD | Difference USD | Share |
| --- | ---: | ---: | ---: | ---: |
| Coordination or analysis | 0.46092990 | 0.02909200 | 0.43183790 | 45.7% |
| Planning | 0.47505180 | 0.16404120 | 0.31101060 | 32.9% |
| Build and fixes | 0.38675970 | 0.22027740 | 0.16648230 | 17.6% |
| Reviews | 0.17767395 | 0.14237900 | 0.03529495 | 3.7% |

TypeScript handled sequencing and check execution. The standalone coordinators repeatedly processed the working context. The two coordination roles versus one analyst account for 70.8% of the P1 cost gap. In P4 the largest contribution was planning, where the Astra sessions cost USD 0.42455320 for skills and USD 0.15402400 for the runner. In P1 runner reviews actually cost USD 0.00675450 more than skills reviews.

Moving from P1 to P4 increased standalone cost by USD 0.48360465. The planner accounted for USD 0.37405460 of the increase. In the runner the planner cost rose by USD 0.14400680 while other roles became cheaper in aggregate. Moving from P4 to P5 more than doubled standalone cost. W07 provided stronger evidence of correctness. The different fixes and coverage prevent attributing that improvement to the model alone.

Another way to account for the same P1 and P4 difference is by token type. Fresh input contributed USD 0.21058800, cached input USD 0.45780775 and output USD 0.27623000. Over 95% of the standalone teams' input was cached in these two runs. A cached token costs one twentieth of a fresh input token here, so the percentage drop in tokens overstates the reduction in estimated cost.

Each role cell gives sessions and estimated USD. Coordination groups two standalone coordinators or one runner analyst. Build includes implementers and correctors. Reviews include plan review and all code reviews. A new review in an existing session adds tokens and cost without increasing its session count.

| Run | Coordination or analysis | Planning | Build and fixes | Reviews |
| --- | ---: | ---: | ---: | ---: |
| W03 | 2 / 0.21707820 | 1 / 0.05049860 | 3 / 0.17158165 | 4 / 0.06924690 |
| W04 | 1 / 0.01433400 | 1 / 0.01001720 | 3 / 0.12167900 | 4 / 0.07600140 |
| W05 | 2 / 0.24385170 | 1 / 0.42455320 | 3 / 0.21517805 | 4 / 0.10842705 |
| W06 | 1 / 0.01475800 | 1 / 0.15402400 | 3 / 0.09859840 | 4 / 0.06637760 |
| W07 | 2 / 0.73988750 | 1 / 0.43526080 | 3 / 0.74021640 | 4 / 0.40729190 |
| W08 | 1 / 0.03332200 | 2 / 0.35813600 | — | 2 / 0.10415800 |

| Run | Fresh input USD | Cached input USD | Output USD |
| --- | ---: | ---: | ---: |
| W03 | 0.17410700 | 0.18440335 | 0.14989500 |
| W04 | 0.14914800 | 0.00111360 | 0.07177000 |
| W05 | 0.41058600 | 0.27637400 | 0.30505000 |
| W06 | 0.22495700 | 0.00185600 | 0.10694500 |
| W07 | 0.89227400 | 0.67533260 | 0.75505000 |
| W08 | 0.32129600 | 0.00000000 | 0.17432000 |

## What the comparison measures

The [Wallet task](cases/projects/java/project/TASK.md) asks a clerk to retry a lost response without a second charge or refund. Each candidate had to preserve old balances, isolate keys, persist the complete history in one file, replace the file atomically, maintain Java package boundaries, supply executable tests, document operations and make coherent Git commits.

We started eight clean clones from the same Git tree and gave each the task plus the original [desk contract](cases/projects/java/project/README.md). Each profile ran once per team, skills first. The first attempt started at 08:46:48 UTC. The last ended at 09:23 UTC. The two solo baselines ran once each. Other profiles and host checks overlapped. Wall time includes orchestration and the wait for plan approval. Active time subtracts only the approval wait. For skills we measured from the end of planning to the delegated decision. For the runner we used the recorded prompt wait. An experiment coordinator inspected and approved eligible reviewed plans under the user's delegation. No human wait was recorded. Concurrency, fixed order and a single observation limit timing and model comparisons.

- **Plain and rules** used solo Codex CLI. Rules added the shared instructions and model configuration. W02 disclosed the unmet independent review requirement.
- **Standalone skills** used the untouched [delivery](../../skills/deliver-task/SKILL.md) and [implementation](../../skills/implement-change/SKILL.md) procedures from before the adapter change, with experiment-specific model overrides. Fresh coordinators handled planning and implementation, each with up to six child sessions. They could inspect the project, run offline checks and commit. The time limits were 20 minutes for solo or planning and 30 minutes for implementation.
- **Local runner** used the [interactive Java workflow](https://github.com/Czeffik/ai-config/blob/85e725eecae01dd6d1ea7816fa3659b985bd1656/documentation/ai-runner.md#run-a-local-java-experiment) with a new adapter for this packaged starter. TypeScript selected context, sequenced roles, applied edits and ran checks. Model calls had no shell tools. The adapter limits edits to 16 paths and admits new Java files only in directories containing tracked Java sources, excluding the composition root. The common task allows new subpackages. The runner deliberately leaves an uncommitted patch. That precludes passing the commit criterion even for a working product. Both teams had up to two code correction rounds.

These workflows differ in instructions, context, tools, review strategy and Git access. The results describe those bundles. They cannot establish the isolated effect of replacing a model coordinator or predict a production delivery receipt.

## Verification and accounting

The existing [Java evaluator](../../documentation/java-evaluations.md) supplied the fixture, independent Docker checks, architecture rules and assessment rubric. A separate local harness ran the eight conditions. This experiment is outside the generated delivery and workflow series. The qualified starter passed 2/2 public checks and 0/6 hidden scenarios. The reference passed 6/6 hidden scenarios. Both passed 12/12 architecture rules. Negative controls scored 0/12 and 10/12.

We froze all submitted files, including untracked files, checked the task and public tests against the starter and graded copies in separate offline containers. A submitted suite pass records the exit of a participant-controlled entry point. An independent LLM assessor first examined randomized packets with source, changes and history, then assessed the handoffs and review records. An empty history can reveal how a candidate was produced. [Product acceptance](../evals_runner/src/domain/delivery_review.py) requires passing automated checks and all six product criteria. Internal review evidence is separate.

Two additional diagnostics ran after delivery in a non-root container. These preserve the standard grades.

1. Open a wallet with 735 cents. Remove directory write access before paying one cent, then again before refunding it. Each failure must return exit 2, empty stdout and `storage-error` on stderr, preserve the file and leave no extra entry. Restore access, retry and replay. Verify the resulting balances of 734 and 735 cents and unchanged bytes on replay.
2. Keep the refunded cent in the candidate's own file format and change the balance from 735 to zero. Repeat `pay a 1`. With no top-ups, opening credit equals current balance plus outstanding payments. A one-cent refund on zero opening credit is impossible. The [prior Wallet assessment](https://github.com/Czeffik/ai-config/blob/c67428f2065ee7e0b68213e3adec24e1abafbb84/tests/evals/java-wallet-2026-12-13-182245Z-76583cf4.md) requires a storage error on this damaged input. This probe does not show that normal transactions generated corrupt data.

The amounts are **estimated API equivalents in USD**, using the [daily Standard short-context rates](https://developers.openai.com/api/docs/pricing/) captured on 28 December. Per million fresh input, cached input and output tokens, Terra cost 1 / 0.05 / 5, Sol 2 / 0.10 / 10 and Astra 8 / 0.40 / 40. We reconciled linked standalone responses with thread usage, and local calls with runner totals. The runner CLI showed unknown prices. We priced the recorded counts offline after each run. The [cost calculator](../../ai-runner/src/domain/usage/api-equivalent.ts) applied the same snapshot to both, using requested models when effective settings were unknown. Cached input is part of total input. Reasoning tokens are part of output. Estimates include participant rework. They exclude experiment supervision, adapter development, grading, external review and future repairs. Actual ChatGPT credits and billing are unknown.

| Reproduction detail | Value |
| --- | --- |
| Original skills, rules and grader | `fcd73af0ca21cff6047df303f1b81963e9956c74` |
| Local runner including Java adapter | `85e725eecae01dd6d1ea7816fa3659b985bd1656` |
| Starter tree | `7049cf1969a5c8751ecf881f9d3d7da9ae0dc4e0` |
| Task and original desk contract SHA-256 | `2e74e4c868695bb1cf7a20a5bb34bbb016d8c7d65ac99eb1864ffb3166b7cda3` |
| Rate snapshot SHA-256 | `4d1f6a0441d0281049dac4fb35f2b0add6ab05865ebeed6e0f460e9e25792a3c` |
| Codex CLI and Node.js | 0.177.4 and 26.15.1 |
| JDK and compilation | Temurin 25.0.2 with `--release 21 -proc:none` |
| Offline image | `sha256:5be2de72020e933ab2be18918bcfaaa644d162dd370ea556dc2270c235c5ed77` |

## Candidate records

Commit prefixes refer to the isolated starter repositories, in order. The digest identifies the sorted SHA-256 file manifest for the entire final tree excluding Git metadata. Raw sessions and candidate files stay private.

| Run | Candidate commits | Manifest SHA-256 |
| --- | --- | --- |
| W01 | `a5281a1`, `5b40070` | `9ad2104c86e8ba98170efdb0fd6fe8679a73a08578f2e774209caab2a3e010ca` |
| W02 | `08bbe63` | `4c3cdc07ece720b33de2b2dac9cbf4c0c5605049765df648eefd167836bf7afa` |
| W03 | `9a9d868`, `998ae00`, `10275fc` | `48a2e2f45f3d37ec71ef2261b5f707151de7bb4cd509821edf44c3e0d2e020dc` |
| W04 | None | `25e214b6d7d8846a7db14d5610dacc3ec13ea5bd602e0d8528f3e0fe3720829e` |
| W05 | `eb8f6ee`, `ca27cdc`, `5ca8613` | `bd8620cac098a34de6ef912c9c6f5e4e261c0253ee30995455f9035ef77bc9a3` |
| W06 | None | `8afdde5a11c1e7a1ea5acc2f9b65603589267549246083efb3cd8f32e4edb7b5` |
| W07 | `5b0601a`, `d352897`, `e36a310` | `c98ea421db9ae7104c4504f679be1c5b71f1e2058e9153330201e514072cb3bf` |
| W08 | None | `df8f2cccd7a6c188856eaefd5c9c1b95ec7878e7de75a1dfd80fc0046f7259da` |
