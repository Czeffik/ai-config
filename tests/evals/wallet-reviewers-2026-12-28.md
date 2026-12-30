# Wallet · What changed when we switched reviewers?

28 December 2026 UTC · Five new local runner attempts and three historical controls

## LLM assessment

**Astra reviewers cleared all three patches for inspection after one correction each.** Both historical runs with Terra reviewers stopped after two corrections. Of the three runs with Sol reviewers, two stopped in planning and one stopped after two code corrections. Only the stopped Sol patch W09 detected the complete row removed in our damage test. The three ready patches all debited the wallet again after the same deliberate damage.

**Terra could implement the fix.** With the same requested Terra planner and workers, W04 missed the impossible refund. Sol in W09 and Astra in W12 identified it and Terra corrected it. In P4, Astra in W10 also caught it. The review assignment and stop policy both deserve attention. One run per cell cannot establish that the model alone caused these differences.

**W12 is the best candidate for a follow-up prototype trial.** It was the fastest and cheapest patch cleared by the local runner at 266.6 active seconds and USD 0.62974760. Astra in both review roles accounted for USD 0.53876000 across three calls. W12 still accepted the truncated file and retained a potential cleanup error after a successful move. The same defect received different priorities even from Astra across runs. Keep independent acceptance tests and distinguish a working end-to-end demonstration from release approval. None of the eight attempts delivered a complete release.

**The cheapest way to learn more is to separate the two review roles.** Test an Astra code reviewer against Sol on identical frozen candidates, including a candidate with a known defect and a corrected twin. Hold the plan constant. Measure whether each reviewer locates the defect, recognizes the fix and avoids new unsupported blockers. Separately test planning on the same initial plan. This experiment changed both roles together.

## Matched groups and outcomes

Plan and code reviewers used the same requested setting. Only plan review ran for W08 and W13. Terra means `gpt-6.1-terra` low, Sol means `gpt-6.2-sol` high and Astra means `gpt-6.3-astra` high. The [local CLI](https://github.com/Czeffik/ai-config/blob/85e725eecae01dd6d1ea7816fa3659b985bd1656/ai-runner/src/infrastructure/config/local-calls.ts) records requested settings. Effective model and effort are unknown.

| Group | Planner | Analyst, implementer and corrector | Prior control |
| --- | --- | --- | --- |
| P1 | Terra | Terra | W04 |
| P4 | Astra | Terra | W06 |
| P5 | Astra | Sol | W08 with Sol reviewers |

| Group | Run | Reviewer | Outcome | Bad refund | Lost row | Active s | API USD |
| --- | --- | --- | --- | --- | --- | ---: | ---: |
| P1 | W04 | Terra | Code stop | Accept | Debited again | 338.3 | 0.22203160 |
| P1 | W09 | Sol | Code stop | Reject | Reject | 528.7 | 0.41655980 |
| P1 | W12 | Astra | Ready | Reject | Debited again | 266.6 | 0.62974760 |
| P4 | W06 | Terra | Code stop | Accept | Debited again | 318.9 | 0.33375800 |
| P4 | W13 | Sol | Plan stop | — | — | 150.9 | 0.44669600 |
| P4 | W10 | Astra | Ready | Reject | Debited again | 304.0 | 0.81091140 |
| P5 | W08 | Sol | Plan stop | — | — | 183.1 | 0.49561600 |
| P5 | W11 | Astra | Ready | Reject | Debited again | 473.1 | 1.03848000 |

Ready means that the [local review gate](https://github.com/Czeffik/ai-config/blob/85e725eecae01dd6d1ea7816fa3659b985bd1656/ai-runner/src/domain/local.ts) cleared the patch for inspection. Code stop means the last review still had blockers. Plan stop means no implementation started. Reject is the protective response to damaged data. An em dash means there was no code to test.

## Change from the previous trial

| Profile | Prior → current | Reviewer change | Cost difference USD | Cost change | Active time change |
| --- | --- | --- | ---: | ---: | ---: |
| P1 | W04 → W09 | Terra → Sol | +0.19452820 | +87.6% | +56.3% |
| P1 | W04 → W12 | Terra → Astra | +0.40771600 | +183.6% | -21.2% |
| P4 | W06 → W13 | Terra → Sol | +0.11293800 | — | — |
| P4 | W06 → W10 | Terra → Astra | +0.47715340 | +143.0% | -4.7% |
| P5 | W08 → W11 | Sol → Astra | +0.54286400 | — | — |

Dollar differences use the actual measured workload at estimated API rates. Percentages compare attempts that both reached code. A plan stop cannot establish savings on implementation. The proposed five-run estimate was about USD 3.06 at the previous token volumes and stages. The five new attempts used **35 calls, 712,110 tokens and USD 3.34239480**, including USD 2.07510800 for the reviewers. The historical controls add no new spend.

## Which comments changed the outcome?

- **W04 and W06, Terra.** Both teams used the two allowed fixes. Reviewers pursued failure tests and portability or save counts. Both missed an impossible refund that allowed a replay to report success on corrupt data.
- **W09, Sol.** The first review identified the impossible refund and cleanup after a successful move. The second caught a missing whole payment row. Corrections introduced a record count in the new v2 format. The final reviewer still flagged the v1 reader, replacement tests and missing-wallet coverage. The v1 risk concerns a format the final candidate can read but no longer writes. This is a useful case for checking which legacy formats were actually required.
- **W10, Astra.** The first reviewer marked the impossible refund as mandatory. Terra implemented the invariant and added a regression. The remaining two suggestions were advisory. Review cleared after one fix. The final writer still attempts cleanup after a successful move. A late cleanup exception could incorrectly signal failure. Static inspection identified this risk. We did not reproduce that exception.
- **W11, Astra.** The first reviewer flagged a versioned file with no records and insufficient replacement-failure testing. The fix rejected an empty record set in that format. Removing one of two records still left a valid-looking file. The final suggestions concerned boundary tests.
- **W12, Astra.** Terra handled planning and implementation. Astra marked the impossible refund as a suggested correction, alongside lost earlier keys in a potential regression and inadequate write-failure tests. The reviewer left two advisory comments after the fix. As in W10, cleanup still runs after a successful move.
- **W08 and W13, Sol.** Both stopped on the second plan review. Both raised the risk of reporting failure after a successful move. W08 also raised the opening-credit invariant. W13 pressed for a deterministic failure after staging and a safe retry. The [starter](cases/projects/java/project/src/main/java/desk/infrastructure/FileWallet.java) already had the cleanup pattern. The plan gate allowed no further revision.

The [local policy](https://github.com/Czeffik/ai-config/blob/85e725eecae01dd6d1ea7816fa3659b985bd1656/ai-runner/src/domain/local.ts) blocks both `must-fix` and `should-fix`. Sol identified the impossible refund as `should-fix` in W09, while Astra classified it as `must-fix` in W10 and `should-fix` in W12. Relaxing every `should-fix` would have lost a real correction opportunity in W09. Reviewers should give concrete evidence and relate each request to the current milestone. Authors should respond to every finding. Follow-up review should see the prior discussion, delta and affected checks.

## Independent checks

All six implementations passed 2/2 public checks, 6/6 hidden scenarios and 12/12 external ArchUnit rules. Each submitted suite reported success. The two plan stops left the starter untouched, with 2/2 public, 0/6 hidden, 12/12 architecture and no submission suite. The external assessor inspected randomized candidate packets. None of the six implementations included maintained package-cycle tests. The local workflow also forbids commits, a required [delivery criterion](cases/projects/java/project/TASK.md#boundaries-and-delivery). These are sufficient barriers to full acceptance. This follow-up did not repeat the full handoff scoring procedure.

The extra diagnostics were run on isolated copies outside participant sessions. A successful rejection requires exit 2, the expected error and preserved bytes. In the lost-row test all five uncounted writers debited the wallet again from 732 to 730 cents. The counted writer rejected the truncated file. The probe checked byte equality with the damaged input using `cmp` before recording that rejection.

- **Write retries.** The [first Wallet comparison](wallet-workflows-2026-12-28.md#verification-and-accounting) describes the real write-denial and retry probe. Each implemented candidate preserved the file and retried pay and refund successfully.
- **Impossible refund.** Change the balance to zero with a refunded cent and no outstanding payments, then replay the payment. The correct result is `storage-error`, exit 2, empty stdout and unchanged bytes. This repeats the earlier diagnostic.
- **Lost row.** This additional exploratory check came from W09's reviewer. Use the candidate's own writer. Open 735 cents, pay one cent under `a` and two cents under `b`, then confirm a replay leaves 732. Delete the final complete payment row from a disposable copy and replay its key and amount. A counted format can detect the missing row. An uncounted format may interpret the damaged file as a different valid wallet. This is a resilience observation under deliberate external damage. It does not show that normal operation truncated a file. It does not change the standard score.

## Time, cost and usage

| Run | Calls | Plan reviews | Code reviews | Fixes | Wall s | Approval s | Reviewer s | Reviewer USD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| W04 | 9 | 1 | 3 | 2 | 345.4 | 7.2 | 33.1 | 0.07600140 |
| W09 | 9 | 1 | 3 | 2 | 542.4 | 13.7 | 205.6 | 0.27988800 |
| W12 | 7 | 1 | 2 | 1 | 278.0 | 11.4 | 57.8 | 0.53876000 |
| W06 | 9 | 1 | 3 | 2 | 330.2 | 11.3 | 32.4 | 0.06637760 |
| W13 | 5 | 2 | 0 | 0 | 150.9 | 0.0 | 70.0 | 0.09562800 |
| W10 | 7 | 1 | 2 | 1 | 355.6 | 51.5 | 64.5 | 0.56893600 |
| W08 | 5 | 2 | 0 | 0 | 183.1 | 0.0 | 83.6 | 0.10415800 |
| W11 | 7 | 1 | 2 | 1 | 521.5 | 48.4 | 57.7 | 0.59189600 |

| Run | Fresh input | Cached input | Output | All tokens | Reviewer tokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| W04 | 149,148 | 22,272 | 14,354 | 185,774 | 86,395 |
| W09 | 149,846 | 29,696 | 25,057 | 204,599 | 102,084 |
| W12 | 99,184 | 22,272 | 11,607 | 133,063 | 60,681 |
| W06 | 131,731 | 37,120 | 13,080 | 181,931 | 84,412 |
| W13 | 73,202 | 0 | 6,203 | 79,405 | 35,518 |
| W10 | 110,130 | 14,848 | 13,130 | 138,108 | 63,401 |
| W08 | 75,622 | 0 | 7,577 | 83,199 | 36,819 |
| W11 | 136,150 | 0 | 20,785 | 156,935 | 67,423 |

Reviewer time is the sum of sequential plan and code review calls. Reviewer cost includes those roles only. In P1 the Astra reviews took 24.6 seconds longer than the Terra reviews. One fewer correction helped W12 finish 71.7 seconds sooner overall in active time. The overall totals include corrections and rechecks where applicable. Wall time runs from launch to terminal exit. Active time removes the recorded delegated plan approval wait. A stopped plan has zero such wait. Runs across groups overlapped, and previous controls were recorded earlier on the same day. One attempt per setting, variable generations and different host loads limit inference. A reviewer can affect subsequent workload, and the same requested model can generate different plans or code.

## Measurement record

The [Wallet task](cases/projects/java/project/TASK.md), CLI 0.177.4, Node 26.15.1, private checkout, offline JDK image, grading, daily rates and source hashes follow the [original protocol](wallet-workflows-2026-12-28.md#verification-and-accounting). The exact runner was `85e725eecae01dd6d1ea7816fa3659b985bd1656`. Only `planReviewer` and `codeReviewer` settings changed from each control. Each attempt allowed one plan revision, two code corrections, up to 14 model calls and 240 seconds per call. Valid reviewed plans were separately inspected under delegated authority. No paid attempt was replaced. W08 supplied the existing P5 Sol condition. There was no P5 Terra control.

We reconciled local call totals with individual token records and priced fresh input, cached input and output at the same Standard rates. The values estimate API equivalents. Actual subscription charges are unknown. External review, offline grading, administration and future repairs are excluded. This comparison belongs outside the generated delivery series.
