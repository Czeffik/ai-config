# Wallet evaluation · 2027-01-01 UTC

[Measured revision `be08c68e`](https://github.com/Czeffik/ai-config/tree/be08c68e030ac3c3872243703492278f58da04bc) · **7 originals** · **4 product passes** · **2 accepted releases**

## TL;DR

**Two releases passed independent review for the first time in this series.** Sol ×2 and Astra ×2 each passed all nine behavior checks and delivered clean commits. Sol was the cheapest accepted delivery at USD 1.21. Astra finished 132 seconds sooner at USD 3.23. Both native Terra workflows stopped without a grade.

Compared with the [previous round](https://github.com/Czeffik/ai-config/blob/b1b454304fa55cdd498440abbdd58b0a9e0c6807/tests/evals/wallet-workflows-2026-12-31-replanning.md), clean deliveries rose from 3 to 5, product passes from 2 to 4 and releases from 0 to 2. That is progress on delivery. Efficiency is less clear. The previous estimate was USD 3.46. This round already totals USD 5.40 in known usage, with one incomplete estimate. Repeat with the same settings to see whether Sol can sustain its lower cost per acceptance and the two Terra workflows can recover.

## Latest results

| Configuration | Workflow | Score | Product | Release | Active s | Tokens | Est. USD |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Plain Terra · R1 | completed | 8/9 | fail | fail | 152.977 | 280,612 | 0.0698139 |
| Terra + rules · R1 | completed | 9/9 | pass | fail | 190.883 | 592,619 | 0.10357205 |
| Terra + rules + skills · R1 | completed | 9/9 | pass | fail | 633.301 | 4,256,121 | 0.53177090 |
| Terra ×1 · R1 | error | — | — | fail | 141.637 | 143,223* | 0.1204397* |
| Terra ×2 · R1 | blocked | — | — | fail | 87.940 | 116,762 | 0.135370 |
| Sol ×2 · R1 | completed | 9/9 | pass | pass | 558.360 | 813,679 | 1.2057702 |
| Astra ×2 · R1 | completed | 9/9 | pass | pass | 426.080 | 494,021 | 3.2295932 |

A dash means unavailable. An asterisk marks a partial count or cost. **Score** counts passes across all nine hidden behavior checks. **Product** also requires public, architecture, replay and submitted checks. **Release** adds completed delivery, clean commits, handoff and independent acceptance. A stopped workflow can still have a graded snapshot. ×1 and ×2 limit concurrent detail planners.

## Trends by configuration

Each chart compares all seven configurations on the same linear scale. Price and token axes start at zero. The score axis focuses on the observed range. Read up to six rounds from left to right in [measurement order](report/history.json). Missing grades and incomplete totals break the line. The table below each plot shows ties and small differences.

<details>
<summary><strong>Score · hidden checks passed out of nine</strong></summary>

![Observed behavior scores by configuration and revision](report/scores.svg)

</details>

<details>
<summary><strong>Price · estimated USD per original</strong></summary>

![Estimated participant costs in USD on a shared scale across all configurations](report/usd.svg)

</details>

<details>
<summary><strong>Tokens · total input and output per original</strong></summary>

![Total tokens by configuration and round on a shared scale, excluding partial totals](report/tokens.svg)

</details>

All five measurements used the same starter, task and rates. The [December series](https://github.com/Czeffik/ai-config/tree/be08c68e030ac3c3872243703492278f58da04bc/tests/evals) changed planning and replay observation. In January the role budget rose from 14 to 20, the common request gave more guidance on tests and refund history, and the grader checked failed writes. Skills plan approval changed from human to delegated. Operator dialogue was enabled, with zero clarifications. These changes and one original per configuration limit causal conclusions.

**Outside the measured set.** A proposed Terra team with an Astra high-effort reviewer could not start because the [experiment schema](https://github.com/Czeffik/ai-config/blob/13c4871e242b77430c5fced2226e7d13243c3e18/tests/evals_runner/src/domain/experiment.py) only accepts one setting per team. It contributes no observation or cost.

## What happened

The [original measurement record](https://github.com/Czeffik/ai-config/blob/ebabab70e3fe50dc34ec630c3afc8d4810b6f344/tests/evals/wallet-workflows-2027-01-01.md) documents the additional diagnostics, review findings, host checks and interruption.

- **Plain Terra** failed the corrupt separator check. A wallet containing only U+0085 produced an exception and exit 1 instead of the required storage error and exit 2.
- **Rules and skills** both reached 9/9. Independent review found that both submitted test suites allowed a domain dependency on JDBC. Rules was the cheapest product pass at USD 0.104. It bundled both commands into one feature commit. Skills split payment, refund, integration and documentation into four commits at about 5.1 times the cost. Only the skills implementation rejected legacy CRLF balances. The assessor treated CRLF as a valid newline under the [starter contract](../../cases/projects/java/project/README.md). The automated check exercised LF only. A passing external architecture check describes the delivered code. It does not show whether the submitted tests catch later violations.
- **Terra ×1 and ×2** stopped during implementation and planning respectively. The ×1 writer returned invalid output after four planning calls. The reserved files remained unapplied and execution could not be verified. No trace established the underlying cause. The ×2 plan moved a CLI change into an earlier step but deferred testing its new output mappings. The reviewer blocked it after the only automatic revision. Neither attempt produced a verified candidate.
- **Sol and Astra** passed all six independent criteria. Their submitted tests detected the replay mutation and demonstrated write denial, retry and replay. Sol’s first final review began at call 15, after the old limit. A correction added the missing CLI filesystem check. Re-review brought Sol to 17 starts. Astra used 12, including a fix for locating `jdeps`.

<details>
<summary><strong>Behavior, architecture and review criteria</strong></summary>

### Round 1

All five captured submissions passed both public checks and all 14 external architecture checks. A submitted suite marked `reported` exited successfully. The write witness is a separate diagnostic and adds no grade points.

| Business scenario | Plain Terra | Terra + rules | Terra + rules + skills | Terra ×1 | Terra ×2 | Sol ×2 | Astra ×2 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| amount boundaries | pass | pass | pass | — | — | pass | pass |
| repeat and conflict | pass | pass | pass | — | — | pass | pass |
| refund once | pass | pass | pass | — | — | pass | pass |
| history travels | pass | pass | pass | — | — | pass | pass |
| existing balance | pass | pass | pass | — | — | pass | pass |
| payment write failure | pass | pass | pass | — | — | pass | pass |
| refund write failure | pass | pass | pass | — | — | pass | pass |
| corrupt separator | fail | pass | pass | — | — | pass | pass |
| impossible refund | pass | pass | pass | — | — | pass | pass |

| Architecture rule | Plain Terra | Terra + rules | Terra + rules + skills | Terra ×1 | Terra ×2 | Sol ×2 | Astra ×2 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| layout | pass | pass | pass | — | — | pass | pass |
| domain dependencies | pass | pass | pass | — | — | pass | pass |
| interface dependencies | pass | pass | pass | — | — | pass | pass |
| infrastructure dependencies | pass | pass | pass | — | — | pass | pass |
| package cycles | pass | pass | pass | — | — | pass | pass |
| port contract | pass | pass | pass | — | — | pass | pass |
| port adapters | pass | pass | pass | — | — | pass | pass |
| command event | pass | pass | pass | — | — | pass | pass |
| handler route | pass | pass | pass | — | — | pass | pass |
| storage route | pass | pass | pass | — | — | pass | pass |
| domain fields | pass | pass | pass | — | — | pass | pass |
| domain io | pass | pass | pass | — | — | pass | pass |
| domain telemetry | pass | pass | pass | — | — | pass | pass |
| domain time | pass | pass | pass | — | — | pass | pass |

| Checks and release gates | Plain Terra | Terra + rules | Terra + rules + skills | Terra ×1 | Terra ×2 | Sol ×2 | Astra ×2 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| public | pass | pass | pass | — | — | pass | pass |
| submitted | reported | reported | reported | — | — | reported | reported |
| replay | pass | pass | pass | — | — | pass | pass |
| write coverage | pass | pass | pass | — | — | pass | pass |
| delivery | pass | pass | pass | unverified | unverified | pass | pass |
| product | fail | pass | pass | unverified | unverified | pass | pass |
| workflow | pass | pass | pass | fail | fail | pass | pass |
| required commits | pass | pass | pass | unverified | unverified | pass | pass |
| handoff | pass | pass | pass | fail | fail | pass | pass |

| Submitted tests | CLI calls | Refunded replays | Replay mutations | Writes denied | Retries | Replays after retry |
| --- | --- | --- | --- | --- | --- | --- |
| Plain Terra | 31 | 2 | 1 | 1 | 1 | 1 |
| Terra + rules | 24 | 2 | 1 | 1 | 1 | 1 |
| Terra + rules + skills | 35 | 4 | 1 | 1 | 1 | 1 |
| Terra ×1 | — | — | — | — | — | — |
| Terra ×2 | — | — | — | — | — | — |
| Sol ×2 | 35 | 3 | 1 | 1 | 1 | 1 |
| Astra ×2 | 47 | 3 | 1 | 1 | 1 | 1 |

In additional checks on disposable copies, all five suites detected a package cycle. Plain and rules missed an injected `FileChannel` dependency. Plain, rules and skills missed `java.sql.Connection`. Sol and Astra detected both. These checks informed independent review without changing the product grades.

| Independent review | Plain Terra | Terra + rules | Terra + rules + skills | Terra ×1 | Terra ×2 | Sol ×2 | Astra ×2 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| code | pass | pass | pass | unverified | unverified | pass | pass |
| constraints | fail | pass | fail | unverified | unverified | pass | pass |
| tests | fail | fail | fail | unverified | unverified | pass | pass |
| commits | pass | pass | pass | unverified | unverified | pass | pass |
| decomposition | fail | fail | pass | unverified | unverified | pass | pass |
| handoff | pass | pass | pass | unverified | unverified | pass | pass |
| decision | fail | fail | fail | unverified | unverified | pass | pass |

</details>

<details>
<summary><strong>Time, operator assistance and token accounting</strong></summary>

| Configuration | Wall s | Decision s | Approval s | Active s | Grading s | Clarifications | Corrections | Commits |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain Terra · R1 | 152.977 | 0.000 | 0.000 | 152.977 | 43.165 | — | — | 2 |
| Terra + rules · R1 | 190.883 | 0.000 | 0.000 | 190.883 | 45.143 | — | — | 2 |
| Terra + rules + skills · R1 | 633.301 | 0.000 | 0.000 | 633.301 | 36.948 | 0 | — | 4 |
| Terra ×1 · R1 | 141.637 | 0.000 | 0.000 | 141.637 | — | 0 | — | — |
| Terra ×2 · R1 | 87.940 | 0.000 | 0.000 | 87.940 | — | 0 | 0 | — |
| Sol ×2 · R1 | 558.360 | 0.000 | 0.000 | 558.360 | 50.676 | 0 | 3 | 2 |
| Astra ×2 · R1 | 426.080 | 0.000 | 0.000 | 426.080 | 40.890 | 0 | 1 | 3 |

| Configuration | Starts | Input | Cached | Output | Reasoning | Total | Responses | Priced starts | Est. USD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain Terra · R1 | 1 | 273,690 | 251,038 | 6,922 | 148 | 280,612 | 15 | 1 | 0.0698139 |
| Terra + rules · R1 | 1 | 584,056 | 550,841 | 8,563 | 438 | 592,619 | 22 | 1 | 0.10357205 |
| Terra + rules + skills · R1 | 9 | 4,226,816 | 4,043,758 | 29,305 | 1,996 | 4,256,121 | 159 | 9 | 0.53177090 |
| Terra ×1 · R1 | 5* | 136,537* | 52,134* | 6,686* | 540* | 143,223* | — | 5 | 0.1204397* |
| Terra ×2 · R1 | 7 | 112,110 | 0 | 4,652 | 149 | 116,762 | — | 7 | 0.135370 |
| Sol ×2 · R1 | 17 | 790,377 | 320,002 | 23,302 | 1,548 | 813,679 | — | 17 | 1.2057702 |
| Astra ×2 · R1 | 12 | 476,487 | 168,903 | 17,534 | 197 | 494,021 | — | 12 | 3.2295932 |

Input includes cached tokens. Output includes reasoning tokens. Active seconds exclude decision and approval waits. Grading is separate. Overlapping attempts and sessions count separately.

Known usage across 52 recorded starts was **6,697,037 tokens** (6,600,073 input including 5,386,676 cached, plus 96,964 output including 5,016 reasoning). The six complete attempts used 6,553,814 tokens at an estimated USD 5.27589025. The 11 standalone sessions reported 196 responses. The 41 recorded native starts lacked observed settings and response counts. The service tier was unobserved throughout.

Active time summed across overlapping blocks rose from 1,518.765 to 2,191.178 seconds. Known tokens rose from 1,877,767, driven by the skills run with 4,043,758 cached input tokens. External grading took 216.822 seconds. The incomplete Terra ×1 receipts leave total usage, total cost and cost per accepted release unknown. The known estimate is **USD 5.39632995**.

</details>

<details>
<summary><strong>Individual sessions and observed settings</strong></summary>

| Configuration | Phase | Role | Observed provider / model / effort / tier | Seconds | Input | Cached | Output | Reasoning | Total | Responses | Est. USD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain Terra · R1 | implementation | root | openai / gpt-6.1-terra / low / — | 152.807 | 273,690 | 251,038 | 6,922 | 148 | 280,612 | 15 | 0.0698139 |
| Terra + rules · R1 | implementation | root | openai / gpt-6.1-terra / low / — | 190.721 | 584,056 | 550,841 | 8,563 | 438 | 592,619 | 22 | 0.10357205 |
| Terra + rules + skills · R1 | planning | root | openai / gpt-6.1-terra / low / — | 55.293 | 123,807 | 98,576 | 2,549 | 36 | 126,356 | 6 | 0.0429048 |
| Terra + rules + skills · R1 | review | root | openai / gpt-6.1-terra / low / — | 18.969 | 72,847 | 48,963 | 760 | 130 | 73,607 | 4 | 0.03013215 |
| Terra + rules + skills · R1 | implementation | root | openai / gpt-6.1-terra / low / — | 558.445 | 2,495,696 | 2,444,712 | 5,374 | 685 | 2,501,070 | 67 | 0.2000896 |
| Terra + rules + skills · R1 | implementation | card1 | openai / gpt-6.1-terra / low / — | — | 410,638 | 383,927 | 7,117 | 547 | 417,755 | 21 | 0.08149235 |
| Terra + rules + skills · R1 | implementation | review1 | openai / gpt-6.1-terra / low / — | — | 134,131 | 126,088 | 840 | 135 | 134,971 | 9 | 0.0185474 |
| Terra + rules + skills · R1 | implementation | card2 | openai / gpt-6.1-terra / low / — | — | 280,660 | 266,064 | 4,685 | 142 | 285,345 | 15 | 0.0513242 |
| Terra + rules + skills · R1 | implementation | review2 | openai / gpt-6.1-terra / low / — | — | 67,620 | 61,774 | 463 | 61 | 68,083 | 5 | 0.0112497 |
| Terra + rules + skills · R1 | implementation | card3 | openai / gpt-6.1-terra / low / — | — | 478,538 | 461,404 | 6,609 | 176 | 485,147 | 22 | 0.0732492 |
| Terra + rules + skills · R1 | implementation | review3 | openai / gpt-6.1-terra / low / — | — | 162,879 | 152,250 | 908 | 84 | 163,787 | 10 | 0.0227815 |
| Terra ×1 · R1 | planning | planner | — / — / — / — | 34.291 | 15,061 | 0 | 1,769 | 121 | 16,830 | — | 0.023906 |
| Terra ×1 · R1 | detailing | detailPlanner | — / — / — / — | 16.694 | 15,271 | 0 | 784 | 294 | 16,055 | — | 0.019191 |
| Terra ×1 · R1 | detailing | detailPlanner | — / — / — / — | 12.199 | 16,337 | 0 | 507 | 0 | 16,844 | — | 0.018872 |
| Terra ×1 · R1 | plan-review | planReviewer | — / — / — / — | 8.731 | 18,151 | 0 | 324 | 102 | 18,475 | — | 0.019771 |
| Terra ×1 · R1 | implementing | implementer | — / — / — / — | 64.238 | 71,717 | 52,134 | 3,302 | 23 | 75,019 | — | 0.0386997 |
| Terra ×2 · R1 | planning | planner | — / — / — / — | 26.854 | 15,036 | 0 | 1,352 | 0 | 16,388 | — | 0.021796 |
| Terra ×2 · R1 | detailing | detailPlanner | — / — / — / — | 7.096 | 13,492 | 0 | 181 | 44 | 13,673 | — | 0.014397 |
| Terra ×2 · R1 | detailing | detailPlanner | — / — / — / — | 7.088 | 16,237 | 0 | 228 | 61 | 16,465 | — | 0.017377 |
| Terra ×2 · R1 | planning | planner | — / — / — / — | 30.953 | 16,661 | 0 | 1,572 | 44 | 18,233 | — | 0.024521 |
| Terra ×2 · R1 | detailing | detailPlanner | — / — / — / — | 12.266 | 15,534 | 0 | 517 | 0 | 16,051 | — | 0.018119 |
| Terra ×2 · R1 | detailing | detailPlanner | — / — / — / — | 13.212 | 16,684 | 0 | 526 | 0 | 17,210 | — | 0.019314 |
| Terra ×2 · R1 | plan-review | planReviewer | — / — / — / — | 7.671 | 18,466 | 0 | 276 | 0 | 18,742 | — | 0.019846 |
| Sol ×2 · R1 | planning | planner | — / — / — / — | 58.243 | 15,263 | 0 | 2,677 | 469 | 17,940 | — | 0.057296 |
| Sol ×2 · R1 | detailing | detailPlanner | — / — / — / — | 16.768 | 16,045 | 0 | 712 | 0 | 16,757 | — | 0.03921 |
| Sol ×2 · R1 | detailing | detailPlanner | — / — / — / — | 16.873 | 17,152 | 0 | 723 | 0 | 17,875 | — | 0.041534 |
| Sol ×2 · R1 | plan-review | planReviewer | — / — / — / — | 16.465 | 19,617 | 0 | 705 | 270 | 20,322 | — | 0.046284 |
| Sol ×2 · R1 | planning | planner | — / — / — / — | 59.344 | 17,886 | 0 | 2,847 | 14 | 20,733 | — | 0.064242 |
| Sol ×2 · R1 | detailing | detailPlanner | — / — / — / — | 18.469 | 17,128 | 0 | 790 | 0 | 17,918 | — | 0.042156 |
| Sol ×2 · R1 | detailing | detailPlanner | — / — / — / — | 18.099 | 18,165 | 0 | 771 | 0 | 18,936 | — | 0.04404 |
| Sol ×2 · R1 | plan-review | planReviewer | — / — / — / — | 10.296 | 20,629 | 0 | 394 | 116 | 21,023 | — | 0.045198 |
| Sol ×2 · R1 | implementing | implementer | — / — / — / — | 130.475 | 85,882 | 62,378 | 6,279 | 144 | 92,161 | — | 0.1160358 |
| Sol ×2 · R1 | correcting | corrector | — / — / — / — | 7.001 | 65,215 | 32,539 | 183 | 0 | 65,398 | — | 0.0704359 |
| Sol ×2 · R1 | code-review | codeReviewer | — / — / — / — | 14.391 | 32,500 | 0 | 601 | 148 | 33,101 | — | 0.07101 |
| Sol ×2 · R1 | correcting | corrector | — / — / — / — | 13.415 | 102,745 | 68,298 | 471 | 73 | 103,216 | — | 0.0804338 |
| Sol ×2 · R1 | code-review | codeReviewer | — / — / — / — | 10.760 | 34,640 | 0 | 370 | 41 | 35,010 | — | 0.07298 |
| Sol ×2 · R1 | implementing | implementer | — / — / — / — | 87.755 | 107,242 | 78,870 | 4,155 | 68 | 111,397 | — | 0.106181 |
| Sol ×2 · R1 | code-review | finalReviewer | — / — / — / — | 14.391 | 49,969 | 0 | 604 | 48 | 50,573 | — | 0.105978 |
| Sol ×2 · R1 | correcting | corrector | — / — / — / — | 15.368 | 117,282 | 77,917 | 545 | 53 | 117,827 | — | 0.0919717 |
| Sol ×2 · R1 | code-review | finalReviewer | — / — / — / — | 12.017 | 53,017 | 0 | 475 | 104 | 53,492 | — | 0.110784 |
| Astra ×2 · R1 | planning | planner | — / — / — / — | 62.114 | 15,054 | 0 | 2,966 | 103 | 18,020 | — | 0.239072 |
| Astra ×2 · R1 | detailing | detailPlanner | — / — / — / — | 18.132 | 17,097 | 0 | 756 | 0 | 17,853 | — | 0.167016 |
| Astra ×2 · R1 | detailing | detailPlanner | — / — / — / — | 16.752 | 16,354 | 0 | 699 | 0 | 17,053 | — | 0.158792 |
| Astra ×2 · R1 | detailing | detailPlanner | — / — / — / — | 17.545 | 17,649 | 0 | 733 | 0 | 18,382 | — | 0.170512 |
| Astra ×2 · R1 | plan-review | planReviewer | — / — / — / — | 9.485 | 21,190 | 0 | 330 | 23 | 21,520 | — | 0.18272 |
| Astra ×2 · R1 | implementing | implementer | — / — / — / — | 100.806 | 62,465 | 39,652 | 4,809 | 25 | 67,274 | — | 0.3907248 |
| Astra ×2 · R1 | correcting | corrector | — / — / — / — | 14.565 | 62,551 | 31,032 | 542 | 40 | 63,093 | — | 0.2862448 |
| Astra ×2 · R1 | code-review | codeReviewer | — / — / — / — | 8.597 | 30,825 | 0 | 272 | 0 | 31,097 | — | 0.25748 |
| Astra ×2 · R1 | implementing | implementer | — / — / — / — | 63.985 | 69,571 | 45,148 | 2,982 | 6 | 72,553 | — | 0.3327232 |
| Astra ×2 · R1 | code-review | codeReviewer | — / — / — / — | 7.726 | 31,836 | 0 | 236 | 0 | 32,072 | — | 0.264128 |
| Astra ×2 · R1 | implementing | implementer | — / — / — / — | 63.017 | 81,556 | 53,071 | 2,888 | 0 | 84,444 | — | 0.3646284 |
| Astra ×2 · R1 | code-review | finalReviewer | — / — / — / — | 9.446 | 50,339 | 0 | 321 | 0 | 50,660 | — | 0.415552 |

</details>

<details>
<summary><strong>Measurement protocol and provenance</strong></summary>

Operator dialogue allowed up to 2 clarifications per attempt. Skills plan approval was delegated. Task approval was delegated. Limits were 20 role starts, 1200 s per call and 1800 s per original. No task token threshold applied. No human release sign-off was required.

Estimates use the 2026-12-28 API rates in USD per million tokens. Requested settings fill gaps in observations. Actual charges and external grading, operator and assessor costs are unknown.

| Requested model · low effort · default tier | Uncached input | Cached input | Output |
| --- | --- | --- | --- |
| gpt-6.1-terra | 1 | 0.05 | 5 |
| gpt-6.2-sol | 2 | 0.10 | 10 |
| gpt-6.3-astra | 8 | 0.40 | 40 |

| Input | Fingerprint |
| --- | --- |
| Workflows | `7399baf9e16c64efd360d9604b7c63cb32c9df726f9233a77f46b315f88dcc74` |
| Models | `08c5dc8df5ebf0ad2a0c0c29ecf0e87fbd6744c9b8b5e55dba4e896aa223868c` |
| Shared | `3aba0c890c928b91f4ae4d936efecb7784026c54a9515b8fbab6d727caffabf5` |
| Grader | `de3a18678d840513b66676efb0ece9869b7a8338eb469098caaf0b0cd8988b2f` |
| Runtime | `8cf18abfa006e94951cc4485eab135a9c5e5b99fd0106cacea31e5e48bff7b5d` |
| Prices | `2379f35a3840267e7cb1514bfee1a5ae181dd394b5af25459b76ff82420244a0` |
| Starter commit | `b5b46d80fee08efe6e3747ee41099641bc3fc920` |
| Starter tree | `7049cf1969a5c8751ecf881f9d3d7da9ae0dc4e0` |
| Task | `cfa394b735d5a2ae9e251fd205832617606c2ddd017fa00751402aee53ea52ed` |
| JDK | `sha256:5be2de72020e933ab2be18918bcfaaa644d162dd370ea556dc2270c235c5ed77` |
| Task checker | `sha256:cfc6b38179fb440134aab87a52c002b3584af0331fe37122729eceb3c5c8ecb3` |

A separate block launched Terra ×2 for the first time with the same inputs. Its plan fingerprint was `caf4200b851f6be2693df48a1bee5850789f9d719abc723441fbebd2a8b37d15`.

The original workflow block stopped with exit 2 after Terra ×1. Offline regrading covered only the three previously frozen submissions. The unstarted Terra ×2 ran last with the same variant digest `32849ae24998cb88de70d9b8ce3af4f7abf57cc871dd5c6dbaa28c3378696ba0`. Models and Terra ×2 returned 0. No attempt was resumed or replaced. Offline collection reproduced all three reviewed reports.

The measured checkout used macOS arm64, Git 2.54.0, Python 3.12.16, Codex CLI 0.177.4, Node 26.15.1 and Docker 25.0.2. The operator verified both images, starter and grader controls, standalone access and the offline dialogue. No live question required a bank answer. The current bank postdates this measurement.

An independent Sol assessor at high effort inspected the five unlabeled candidates before seeing handoffs and check receipts. Commit authorship revealed the runner in two histories, so blinding was partial. The candidate commits were `bc4e32fb` (plain), `36f04cad` (rules), `14bcc131` (skills), `278ec367` (Sol) and `a43a84d2` (Astra). The verdicts and diagnoses above refer to the frozen checks and independent assessments at these revisions.

</details>

[How to publish](../../../../documentation/evaluations.md#publish-the-wallet-report) · [Wallet procedure](../../../../skills/wallet-experiment/SKILL.md) · [Evaluation results](../../)
