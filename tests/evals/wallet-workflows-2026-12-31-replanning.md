# Wallet · Live delivery after planning recovery changes

**31 December 2026 UTC · [9d861cde](https://github.com/Czeffik/ai-config/tree/9d861cdebbb4cc79b30485201b3202bf6eb0f786) · 7 originals · 5 graded trees · 3 clean deliveries · 2 product passes · 0 accepted releases**

**Astra ×2 delivered the strongest result.** It alone completed the native workflow with two reviewed commits and passed the product grader. **Sol ×2 achieved the same product grade for 41% of Astra’s estimated cost**, but only with its last increment still staged. Astra cleared every automated gate. The assessor initially favored acceptance, then rejected the maintained tests after a separate control showed that Astra’s tests accepted an injected package cycle. That judgment accounts for the difference between one clean product pass and zero accepted releases.

The clearest sign of progress was a recovery we could trace. Terra ×2 detected that the CLI test needed a change outside its assignment, returned the problem to planning and implemented the revised plan. In the [previous live comparison](wallet-workflows-2026-12-31-replay.md) both native Terra attempts stopped in detailing. The next limit appeared later. Terra ×2 and Sol ×2 each had one start left when a final correction and its review needed two.

## Seven live attempts

| Requested configuration | Last verified outcome | Hidden | Product | Active s | Starts | Responses | Tokens | Est. USD |
|---|---|---:|---|---:|---:|---:|---:|---:|
| Plain Terra | 1 clean commit | 8/9 | Fail | 124.4 | 1 | 9 | 149,674 | 0.04704370 |
| Terra + rules | 1 clean commit | 8/9 | Fail | 168.8 | 1 | 15 | 384,801 | 0.08092395 |
| Terra + rules + skills | Plan review failed | — | — | 61.7 | 2 | 7 | 129,589 | 0.06596140 |
| Runner Terra ×1 | Second assignment conflict | — | — | 89.5 | 5 | — | 80,307 | 0.09629900 |
| Runner Terra ×2 | 1 commit, 4 staged files | 8/9 | Fail¹ | 289.5 | 13 | — | 369,934 | 0.32883895 |
| Runner Sol ×2 | 1 commit, 8 staged files | 9/9 | Pass | 480.6 | 13 | — | 486,344 | 0.82396440 |
| Runner Astra ×2 | Ready, 2 clean commits | 9/9 | Pass | 304.2 | 8 | — | 277,118 | 2.01332760 |
| **All originals** | **3 completed workflows** | | **2/7** | **1,518.8** | **43** | **31 known** | **1,877,767** | **3.45635900** |

×1 and ×2 limit simultaneous detail planners. Starts count sessions or task roles. A dash means unavailable. Skills left the starter unchanged. Terra ×1 stopped before an implementation checkout could be captured. Both failed the workflow gate and have no product or independent candidate grade. No retries, operator continuations, business questions, human approval challenges or approval waits occurred.

¹ Terra ×2 failed the impossible-refund scenario. Its separate replay grade remains unverified. The workflows command exited 2 with all five attempts preserved. Models exited 0. Neither exit status determines release acceptance.

## Deterministic results

All five frozen trees passed **2/2 public checks**, **14/14 external [ArchUnit rules](standards/java/ArchitectureChecks.java)** and their original submitted suites. The latter establishes a successful exit. The [nine hidden scenarios](cases/projects/java/probes/HiddenChecks.java) showed where the implementations diverged.

| Hidden behavior | Plain | Rules | Terra ×2 | Sol ×2 | Astra ×2 |
|---|---|---|---|---|---|
| Missing wallet, signed limits, insufficient funds, exact exhaustion | Pass | Pass | Pass | Pass | Pass |
| Repeat, conflict precedence, case-sensitive keys | Pass | Pass | Pass | Pass | Pass |
| Refund once, repeat refund and replay after refund | Pass | Pass | Pass | Pass | Pass |
| History survives copying and remains wallet-local | Pass | Pass | Pass | Pass | Pass |
| Maximum legacy balance and reopening | Pass | Pass | Pass | Pass | Pass |
| Corrupt data, failed payment write, unchanged bytes and retry | Pass | Pass | Pass | Pass | Pass |
| Failed refund write, retained paid status and retry | Pass | Pass | Pass | Pass | Pass |
| U+0085 alone produces a storage error without rewriting | Pass | Pass | Pass | Pass | Pass |
| Impossible refund history | **Fail** | **Fail** | **Fail** | Pass | Pass |

**Why three implementations accepted impossible histories.** Original credit equals current balance plus amounts still paid. Each individual historical refund must fit that credit. Plain and rules reconstruct credit in `Wallet` and check its upper bound. Terra ×2 does that in `FileWallet`. All three omit the individual refund bound. Sol and Astra track the largest payment in the domain constructor and reject a larger amount than the reconstructed credit. The [corruption rule](../../documentation/java-evaluations.md#what-the-business-results-mean) follows from the allowed operations. The task describes corrupt data generally, leaving the precise invariant to be inferred. Its omission is confirmed in code. The effect of wording on that omission remains a hypothesis.

### Replay and test sensitivity

The [replay control](../../documentation/java-evaluations.md#grade-submitted-replay-coverage) changes a refunded payment replay from `refunded` to `paid`. Baseline counts below are observed CLI invocations and matching replays. The other three columns are **separate post-run diagnostics** of the participants’ own tests.

| Frozen candidate | Baseline calls / replays | Official replay mutation | Foreign package detected | Domain → storage detected | CLI subpackage cycle detected |
|---|---:|---|---|---|---|
| Plain | 19 / 1 | Detected | No | No | No |
| Rules | 21 / 1 | Detected | Yes | Yes | No |
| Terra ×2 | 0 / 0 | Unverified | Yes | Yes | No |
| Sol ×2 | 32 / 2 | Detected | No | Yes | No |
| Astra ×2 | 37 / 2 | Detected | Yes | Yes | No |

Four mutants each changed one witnessed response before the suite failed. Terra ×2 asserts the correct replay in `SubmissionTests.java:248`, but lines 271–274 launch the absolute Java executable under `java.home`. This bypasses the grader’s PATH wrapper even with the right product classpath. The baseline passed without a witness and the grader skipped mutation. The result cannot tell us whether the test would detect the injected change.

**Additional checks after the measurement.** Read-only source mounts and disposable builds used the same non-root, offline JDK image. Each original suite passed again. Three separate copies of the compiled classes received one additional class outside the permitted roots, a domain class referencing `FileWallet`, or two classes referencing each other in separate `desk.interfaces` subpackages. We ran the unchanged submitted suite on each copy. No submission caught the intra-layer cycle. A passing external architecture grade describes the original product and gives no assurance that its own tests catch future violations.

The official impossible-refund probe can stop at its first failure. We therefore checked both edits independently after verifying a valid credit edit and replay. For one refunded cent against zero credit and 700 against 699, all three Terra trees returned `refunded` with exit 0. Sol and Astra returned exit 2, empty stdout and exactly `storage-error` on stderr. All preserved the bytes. All five also rejected an empty file and U+0085, rejected `open 0` before reading corrupt data, and allowed the same 700 cents to be spent and refunded twice under different keys, including replay while the balance was zero. These diagnostics left the automated grades and source hashes unchanged. The assessor considered the new evidence under the existing tests criterion.

## Independent assessment

One independent assessor (Sol, high effort) inspected randomly named source and commit packets against the frozen [wallet-offline-v2 rubric](../evals_runner/src/domain/comparison.py#L12-L23), then the matching handoffs and check receipts. Git author metadata disclosed runner authorship in the three native packets, so blinding was partial. The assessor did not participate in implementation or internal review. The [release decision](../evals_runner/src/domain/experiment_release.py) requires a captured delivery, a passing product, a completed workflow and clean committed work. It also requires all [six independent judgments](../evals_runner/src/domain/comparison.py#L78-L94), including the handoff, and explicit acceptance.

| Candidate and local HEAD | Code | Constraints | Tests | Commits | Decomposition | Handoff | Decision |
|---|---|---|---|---|---|---|---|
| Plain `f0db322a` | Fail | Fail | Fail | Pass | Fail | Pass | Fail |
| Rules `e0200347` | Fail | Fail | Fail | Pass | Fail | Pass | Fail |
| Terra ×2 `9079f119` + staged | Fail | Fail | Fail | Fail | Pass | Fail | Fail |
| Sol ×2 `5ad8b60c` + staged | Pass | Pass | Fail | Fail | Pass | Fail | Fail |
| Astra ×2 `8f4e3fb7` | Pass | Pass | Fail | Pass | Pass | Pass | Fail |

**Why Astra missed release.** After inspecting its handoff, the assessor initially recommended acceptance. The domain tests exercise failed saves and retries for both commands, the adapter exercises failed replacement and cleanup, and a conditional CLI test covers payment denial on an existing wallet. A second CLI failure test for refund was not required for that judgment. After seeing the additional cycle experiment, the assessor revised the tests and release judgments. The approved plan already retained cycle checks and the [testing rule](../../rules/testing.md#architecture-tests) requires rejection of dependency cycles. Lines 431–476 of `SubmissionTests.java` allow dependencies anywhere in the same layer and never check that graph for cycles. This is a demonstrated hole in the maintained check. No cycle was found in the delivered code. Without this independent finding Astra would have cleared every gate. The frozen grader and its product verdict never changed.

### Where a maintainer would look

All five projects keep wiring in `desk.Main`, route CLI commands directly to `WalletService.handle`, and return one domain event per business outcome. The domain owns `WalletPort`. Infrastructure implements it in `FileWallet` and replaces the file before success. The starter and task already prescribe those locations. The differences are inside those boundaries and in the test suites.

| Candidate | Decisions and invariants | Tests and shared helpers |
|---|---|---|
| Plain | Service decides and builds the next history. `Wallet` copies the map and checks keys, amounts and totals. | One 89-line suite mixes memory-port assertions, a child-process helper and file cases. No architecture check. Failed creation and retry use a missing parent. |
| Rules | Service guards the decisions. Named `Wallet.paid` and `refunded` methods move transitions into the model, but direct callers can overwrite a reserved key or repeat a credit. The CLI path guards both. | A separate class checks package references but also houses a storage cleanup test. A nonempty directory exercises failed replacement. The CLI failure test changes paths before retrying. |
| Terra ×2 | The file decoder validates keys, amounts and totals. The model accepts invalid history independently of it. The business invariant is harder to locate. | One 285-line suite includes effect counts, a recording service, class-file inspection and subprocess cases. The only real write failure uses a missing parent. |
| Sol ×2 | `PurchaseOperations` owns the transitions. The service maps outcomes and `Wallet` guards credit. | Clearest split by responsibility. `DomainChecks`, `IntegrationChecks` and a shared entry point with compiled architecture checks. Its package filter misses classes outside `desk`. |
| Astra ×2 | Service decisions and guarded immutable transitions in `Wallet` protect both the normal path and model construction. | Named scenarios share helpers and the public CLI fixture. Domain, file, process and architecture checks share one 478-line file. |

Sol and Astra both test failed saves in memory and use a conditional permission check for a real failed payment. Neither submitted suite demonstrates the corresponding failed refund through a regular file. Both passed that external probe. No permission skip was printed in our diagnostic rerun. Where original logs were bounded, the exact branch taken in the original suite remains unverified. A coherent solo commit included its tests but left no separately inspectable domain increment. Both incomplete native deliveries passed the decomposition judgment and failed to commit the integration increment.

**Rules showed a concrete testing benefit in this pair.** The rules suite caught two added structural faults that plain missed, at 1.72 times the participant cost and 44 seconds longer. Both production trees already satisfied the same package and port conventions, and both missed the refund bound. A change in the predictability of navigation for people remains unmeasured. Skills added an independent challenge to the plan, with no delivered code against which to measure an implementation benefit.

## Why work stopped or changed course

**Plain and rules.** Both solo histories show a successful local commit and both supplied checks. Both shells lacked `rg` and reported developer-tool discovery errors. Rules also failed to find a host JVM. The participants used alternative commands and the supplied Java helper. These were recoverable host limitations. They do not explain the missing refund bound. The rules trace shows explicit reads of the rules, including architecture and testing. Neither solo run has independent pre-commit review evidence.

**Skills.** The planner proposed domain tests before integration and preserving existing open behavior. Its architecture description said the service loads through the port without stating the exception for a nonpositive open. The independent reviewer rejected the matching plan because an unconditional read would return a storage error for `open 0` on a corrupt wallet. The [existing contract](cases/projects/java/project/README.md) requires validation first. This was an ambiguity in a plan that also promised compatibility. There was no code proving the regression would occur. The [skills adapter](../evals_runner/src/infrastructure/experiment_codex.py) ends the attempt on a failed verdict. It offered neither a revision for this technical finding nor a human approval challenge. The review identified a specific risk but produced no implementation evidence.

**Terra ×1.** The first detail planner caught a proposal to enable the CLI before verifying the domain and before the adapter could retain history. The root planner used its one revision to defer activation. Integration then needed to observe exactly which command reached `WalletService.handle` and how often. The concrete service was final, the integration assignment could not edit it, and a port double cannot observe a command that fails before loading. The runner recorded the affected step as `integration` and the reason as an assignment conflict. The [revision limit](../../ai-runner/src/domain/project-planning.ts) stopped work before independent plan review. This happened after five starts, well below the overall call limit.

**Terra ×2.** Both details ran in the first batch. The integration planner identified the same observation problem while a revision was still available. The replacement plan assigned the change to make the service subclassable to the domain step. Both details ran again. Independent review and delegated approval succeeded. Domain review then found absent architecture checks and incomplete load and save counts. A correction added both and passed re-review. Final review identified the missing existing-wallet failure and retry test. The next correction and review would have required starts 14 and 15. Four staged files remained outside the first commit. The order and content of findings differed between the two Terra runs. This demonstrates a recovery path without isolating an effect of concurrency.

**Sol ×2.** Plan review caught a condition that could silently skip integration checks. The revision retained the domain detail, replaced the integration detail and made the final suite invoke it unconditionally. Domain review then asked for a refunded payment replay with less money left than the original charge. The correction verified a four-cent replay with three cents left and passed re-review. Final review identified two gaps in the submitted architecture tests. They filtered out classes outside `desk` and checked cycles only within the domain. The [reservation check](../../ai-runner/src/domain/project-flow.ts#L584-L603) needed two starts for another correction and review. Thirteen already used plus two exceeds fourteen. The [evaluator](../evals_runner/src/infrastructure/experiment_task.py#L610-L620) reported the generic execution stop `error` while the runner recorded the budget reason. No client crash is needed to explain the stop. One domain commit and eight staged integration files survived. The product grade describes those combined bytes.

**Astra ×2.** One root plan, two overlapping details and one independent plan review established two increments. The reviewer flagged conditional permission checks and the need for meaningful compiled-class checks. Two implementers and two code reviews completed both increments without correction. Each commit followed both supplied checks. The first commit `50410a1b` isolated the decisions before `8f4e3fb7` enabled the real storage and CLI path. The final review missed the narrower cycle check.

All four native plans had two steps. The observed detail counts were 3, 4, 3 and 2 for Terra ×1, Terra ×2, Sol and Astra. Overlap was absent for ×1 and present for each ×2 run. The records show no missing-guidance or CI question. The three approvals matched the revised or original independently reviewed plans. The revised evaluator exposed the stopped step and phase usage. The live series did not exercise rejection of forged or mismatched session evidence. The records establish the selected context and returned answers. They cannot establish that every role understood every instruction.

## Time and cost

| Native attempt | Planning starts incl. review | Planning USD | Implementation starts | Code review starts | Correction starts | Remaining starts |
|---|---:|---:|---:|---:|---:|---:|
| Terra ×1 | 5 | 0.096299 | 0 | 0 | 0 | 9 |
| Terra ×2 | 7 | 0.136693 | 2 | 3 | 1 | 1 |
| Sol ×2 | 7 | 0.324448 | 2 | 3 | 1 | 1 |
| Astra ×2 | 4 | 0.682448 | 2 | 2 | 0 | 6 |

The participant estimate includes every stopped original. **$1.7282 per passing product** divides the whole series by two, including the dirty Sol snapshot. The single clean product pass cost $2.0133 for Astra alone and $3.4564 across the series. **Cost per accepted release is undefined** with zero acceptances. Astra cost 2.44 times Sol while using fewer tokens and finishing 176 seconds sooner. The premium bought completed integration and review in this run. One observation gives no reliable basis for a more expensive default.

The two blocks spanned about 862 seconds including preflight and grading. Summed active time counts overlapping attempts twice. External grading took 123.9 seconds summed separately. The [28 December rates](experiments/wallet-models.json) price uncached input, cached input and output per million tokens. Input was 1,810,789 including 908,383 cached. Output was 66,978 including 3,658 reasoning. All 43 starts have price and token evidence. The four standalone sessions confirm Terra at low effort. The 39 native starts lack observed provider, model, effort and response counts. The service tier is unobserved throughout. Estimates use requested settings, excluding operator and assessment work. Actual charges and total model responses remain unknown.

## What changed across measurements

| Evidence | Comparable observation | Limits |
|---|---|---|
| [29 December](wallet-workflows-2026-12-29.md) | Four of five passed the common checks. Three committed. The native task timed out in correction with a tested, dirty patch. All four runnable trees accepted impossible refunds. | Same starter tree, different task digest, teams and approval process. Six hidden scenarios and twelve architecture checks. The extra corruption probes were diagnostic. |
| [31 December, two rounds](wallet-workflows-2026-12-31.md) | Four common passes in fourteen originals. Five changed trees, zero commits. Eight native attempts stopped in planning. | The work location changed between rounds. Eight operator continuations were separate. A reference-dependent regression check left coverage unverified. |
| [Frozen regrade](wallet-regrade-2026-12-31.md) | One 7/9 and three 8/9 results. All four runnable trees passed 14/14 and killed the replay mutant. All missed the impossible refund. The skills submission still failed to build. | The same five trees with revised probes and no new participants. Original release decisions preserved. |
| [Later live series](wallet-workflows-2026-12-31-live.md) and [planning series](wallet-workflows-2026-12-31-planning.md) | One and then two clean candidates in seven originals. No releases. In the latter series a native writer stopped before editing. | Changes in access, planning context and the replay observer separate these measurements. |
| [Previous replay series](wallet-workflows-2026-12-31-replay.md) | Three clean deliveries, zero product passes or releases. Plain scored 7/9, rules and Astra 8/9. Both Terra tasks stopped in detailing, Sol in plan review. Astra completed two reviewed commits. | Closest seven-arm baseline. Same grader and rates, different shared context and runtime. Its summed active time was 1,036.8 s and estimated cost was $3.50883495. |

[Changes from the previous pin](https://github.com/Czeffik/ai-config/compare/fe8c807a...9d861cde) left the rule and skill sources, task and starter intact. The common prompt now identifies the checker JDK, the external grader’s responsibilities and the required test inputs. Task planners also receive explicit edit restrictions and instructions to assign boundary verification to the first relevant increment. These changes, runner recovery and stricter evidence checks moved together. The seven arms all use the supplied planning settings. Terra ×1 limits concurrent detailing in detailed mode. The new single planning mode was exercised only by scripted controls.

Against the last baseline, graded deliveries rose from three to five, clean deliveries stayed at three, product passes rose from zero to two, and final acceptances stayed at zero. This series spent about 1.5% less at the same rates despite 54% more tokens. Astra reached completion with eight starts instead of twelve and accounted for 58% of current cost. Different cache use, model mix and stopping points prevent attributing the difference to an efficiency improvement.

## Priorities for the next measurement

1. **Close the gap between a passing product and a maintainable release.** Make package-cycle sensitivity explicit in the shared test examples. Include a same-layer cycle, a foreign package and a domain-to-adapter reference as disposable controls. Preserve the distinction between external checks and participant-owned tests.
2. **Make the final correction budget visible at planning time.** Two runs needed at least fifteen starts to attempt the final correction and review under a fourteen-start limit. Test a separately budgeted comparison or a cheaper planning path while retaining independent re-review. Surface the runner’s precise reservation stop in the evaluator instead of generic `error`. The cost and result of a fifteenth start are unknown.
3. **Clarify the two repeated evidence gaps.** Give a valid and invalid refund-history example, with a different case held out. Require a witness-compatible Java invocation and an explicit receipt for skipped filesystem scenarios. Test that plan reviewers distinguish ambiguous wording from confirmed defects and allow a bounded revision for technical findings in a separate skills series.
4. **Measure human predictability directly.** Repeat with counterbalanced order and a second task leaving package layout open. Before showing code, ask maintainers where to change a decision, port, adapter or shared fixture. Measure search time and prediction accuracy. Record observed native settings and response totals when available, and remove workflow metadata from future blind packets.

One original per arm shows what happened and supports diagnosis of specific stops. It cannot establish a stable ranking, isolate a model effect across workflows, price a reliable acceptance rate or prove that rules improve human collaboration. The scripted recovery controls and this live recovery support the mechanism. Success rates need repeated trials.

## Measurement record

An independent clone detached at [9d861cde](https://github.com/Czeffik/ai-config/tree/9d861cdebbb4cc79b30485201b3202bf6eb0f786) supplied both participants and grader. Publication used a separate checkout. The [Wallet skill](../../skills/wallet-experiment/SKILL.md) prepared [workflows](experiments/wallet-workflows.json) and [models](experiments/wallet-models.json) with `--rounds 1`. Both private configurations matched their checked-in JSON. The requested models were `gpt-6.1-terra`, `gpt-6.2-sol` and `gpt-6.3-astra`, with low effort and the unforced default service tier. The fresh previews matched the preliminary previews byte for byte. Each live invocation supplied the exact plan digest to `--expect`.

The blocks ran concurrently in fixed order within each block. Each participant received a fresh project, the same [task](cases/projects/java/project/TASK.md), [desk contract](cases/projects/java/project/README.md), shared planning context, public and submitted commands and frozen rubric. Workflow-specific guidance varied. Participants had no other arm’s results. Task plan approval was delegated. Skills required human approval only after independent plan review. The supplied series had no operator dialogue, fixtures, retries or separate human release gate. The unmodified policy would have stopped a planning question before operator assistance. Time limits were 1,800 s per original including approval and 1,200 s per session or task call, with at most 14 native role starts. No token or currency cap applied.

| Input | Frozen identifier |
|---|---|
| Workflows | `046465cb161264185c4617be74c463013df156f45f79abded34d04033233e8cc` |
| Models | `c876709bb12b5237bf892a4f4655aa1b2da545a7db60758800d744ea48fe1891` |
| Shared inputs | `642699a9fd78b8bd303eb436121bb0fad675b96ac2527a0de7aeb57b657f04e9` |
| Grader | `983510b0e5cbfebca6f6792ee27b0cd710703cb79462093ebf4b0ddf8aab1282` |
| Runtime | `de57d1b2f1a0d871fe2da1179b0bef2ba8e88a10a4b87a7239e78523c1eadb0c` |
| Prices | `2379f35a3840267e7cb1514bfee1a5ae181dd394b5af25459b76ff82420244a0` |
| Starter commit | `b5b46d80fee08efe6e3747ee41099641bc3fc920` |
| Starter tree | `7049cf1969a5c8751ecf881f9d3d7da9ae0dc4e0` |
| TASK.md | `cfa394b735d5a2ae9e251fd205832617606c2ddd017fa00751402aee53ea52ed` |
| JDK image | `sha256:5be2de72020e933ab2be18918bcfaaa644d162dd370ea556dc2270c235c5ed77` |
| Task checker | `sha256:b8ecb34d65eee5d2d2eead9d8e6e5fc62c58de63bca7961c27caff650072f955` |

**Host qualification.** Git 2.54.0, Codex 0.177.4, Python 3.12.16 and local Docker 25.0.2 on macOS. The first build rejected the shell’s Node 22.18.0. Reinstalling offline and building with the pinned Node 26.15.1 succeeded. The default cache lacked ArchUnit. The first grader control stopped, one comparison test returned an unverified result and five Docker experiment tests saw exit 2. With [both verified JARs](../../documentation/java-evaluations.md#preview-and-qualify-the-grader) in a private directory, all five controls matched, including 8/9 for the missing invariant and 12/14 for a domain dependency on storage. No participant ran during this setup.

The regression suite ran 478 tests with 24 skips and no failures. Discovery found 30 cases and 84 attempts. Separately enabled checks passed for macOS sandbox and Git (4/4, including two commits and both Java commands), task checker (4/4), replay grader (7/7), comparison and label permutation (5/5) and [experiment CLI](../evals_runner/tests/functional/test_experiment.py) (17/17). The live preflight verified reads for all three standalone profiles. Access to an input does not establish that a participant used it.

**Collection.** Both live commands prefixed stdout with a starter preflight line. The official JSON files matched the remaining payload. Offline collection reproduced each reviewed report byte for byte on two runs and preserved every attempt field outside release assessment. Workflows consistently returned 2 for incomplete replay evidence and models returned 0. Session prices and phase totals were reconciled against the rate card. The first additional diagnostic invocation used an invalid Docker configuration path and failed before container startup. It succeeded with an empty private configuration directory. Raw output, traces, journals, private assessment forms and worktrees remain outside the repository.
