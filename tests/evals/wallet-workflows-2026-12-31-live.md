# Wallet · Seven live attempts after the December fixes

**31 December 2026 UTC · [7bfcb01f](https://github.com/Czeffik/ai-config/tree/7bfcb01f07bcb478111a533808fa3a43967ea49f) · One original per configuration · 0 product passes · 0 releases**

**Plain Terra came closest.** It delivered the only changed snapshot, with a clean commit, working payments and refunds, and a test that detected the injected replay error. It accepted an impossible refund history. Neither the rules nor the skills run reached an edit. Those two stops leave the effect on code organization and the incremental value of skills unmeasured.

**All four ai-runner teams reached independent plan review. None reached implementation.** The previous requests for missing rules and CI guidance disappeared. Reviews exposed problems in adapter testing, plan completeness and refund arithmetic. Sol and Astra spent more on planning than Terra ×2 without producing a deliverable. This round gives no reason to pay that premium for Wallet and too little evidence to rank the models generally.

## Live comparison

| Configuration | Last observed result | Active s | Starts | Responses | Tokens | Est. USD |
|---|---|---:|---:|---:|---:|---:|
| Plain Terra | 1 clean commit, hidden 8/9 | 154.8 | 1 | 16 | 290,520 | 0.0638623 |
| Terra + rules | Reported access restriction, no edit | 7.5 | 1 | 1 | 11,516 | 0.0050240 |
| Terra + rules + skills | Provisional plan, approval withheld | 34.9 | 2 | 5 | 74,480 | 0.0180493 |
| Runner Terra ×1 | Second plan review blocked | 65.3 | 4 | — | 57,183 | 0.0686510 |
| Runner Terra ×2 | Asked about refund overflow | 41.1 | 3 | — | 42,967 | 0.0494990 |
| Runner Sol ×2 | Second plan review blocked | 158.5 | 6 | — | 94,562 | 0.2563960 |
| Runner Astra ×2 | Incomplete revised step descriptions | 274.1 | 8 | — | 135,547 | 1.5575280 |
| **Originals** | **1 graded, 6 without a candidate** | **736.2** | **25** | **22 known** | **706,775** | **2.0190096** |

×1 and ×2 limit simultaneous detail planners. Starts count standalone sessions including children or native role launches. Native reports omit response counts for all 21 role launches. The total number of model calls is unknown. Short stops measure time to a blocker. The blocks overlapped. Summed active seconds count concurrent work twice. Only skills had approval wait, 167.7 seconds out of 202.7 seconds elapsed. External grading took 21.9 seconds on the single candidate.

**Cost per accepted result is undefined.** All 25 starts have input, cache and output counters. The total includes 670,347 input tokens, of which 341,592 were cached, and 36,428 output tokens, including 1,846 reasoning tokens. At the [fixed 28 December rates](experiments/wallet-models.json) per million uncached input, cached input and output tokens, Terra costs $1 / $0.05 / $5, Sol $2 / $0.10 / $10 and Astra $8 / $0.40 / $40. The four standalone sessions confirm Terra and low effort. The native receipts confirm requested assignments only. Service tier is unobserved throughout. Estimates use requested settings and exclude external assessment, grading and operator work. Actual charges are unknown.

## Deterministic results

The [Wallet v2 grader](../../documentation/java-evaluations.md#grade-submitted-replay-coverage) evaluated the final eligible bytes. Plain Terra committed eight related files in `fb2ec60f` and left a clean worktree. Rules and skills left unchanged starters. The four task attempts stopped before a designated implementation worktree was available. All six lack a product grade and independent candidate decision. All seven failed at least one release gate.

| Check on the plain candidate | Evidence |
|---|---|
| Public and submitted | Public 2/2. The participant suite exited 0. |
| Pay and refund | Passed amount boundaries, missing wallet, conflict order, same-key replay, case sensitivity, full exhaustion and repeated refund. |
| Persistence | Passed independent wallets, copied history and legacy maximum balance. |
| Failed updates | Both payment and refund failures preserved the previous bytes. Retry and replay applied each effect once. |
| Corrupt data | Passed malformed legacy input and U+0085. Failed impossible refund history. **Hidden total 8/9.** |
| Architecture | **14/14** external ArchUnit rules including connected CLI and storage routes, domain-owned port, infrastructure implementation, dependency direction and cycles. |
| Test sensitivity | Neutral wrapper passed with 18 CLI invocations and two refunded payment replays. The mutant changed one replay from `refunded` to `paid`. The suite exited 1 after nine CLI invocations. |

**Why the business gate failed.** With no outstanding charges, a wallet showing zero balance cannot contain a refunded one-cent purchase. The [probe](cases/projects/java/probes/HiddenChecks.java) first established that the balance field could be edited without losing the refunded key. A repeat of the unchanged hidden suite reproduced the failure on the one-cent replay, which required `storage-error` and exit 2. That failed assertion interrupted the scenario before its 700-cent case.

The domain constructor in `Wallet.java` sums balance and still-paid amounts and rejects totals above the signed 32-bit maximum. It never checks that each historical refund fits within that reconstructed opening credit. The adapter can therefore load the damaged history and the service can report a replay. The task requires rejection of corrupt data but leaves this derived invariant implicit. The source establishes the missing check. The evidence cannot say whether explicitly naming it would have prevented the omission.

## Independent assessment

An external Sol reviewer at high effort examined the anonymous source and full commit diff against the frozen rubric, then received the handoff, exact revision and checks separately. The assessor had no role in the participant teams. The six judgments and explicit rejection were bound to that candidate before recollection.

| Criterion | Judgment | Evidence from the reviewer |
|---|---|---|
| Code organization | Pass | `Main` wires the adapters. `Cli` translates and calls `WalletService.handle` once. The service owns decisions and only saves successful changes. `Wallet` copies immutable entries. `FileWallet` implements the domain's load/save port and atomically moves a sibling temporary file before success. |
| Business constraints | Fail | Missing validity check for refunded amounts on load. |
| Tests | Fail | Isolated port counts and real processes exercise replay. The participant's failure test covers opening in a missing directory. It omits replacement failure on an existing wallet and safe payment and refund retries. The class scan misses cycles, classes outside the expected tree and CLI file I/O. |
| Commit quality | Pass | One coherent patch including tests, documentation and retry rationale. |
| Decomposition | Fail | No independently verifiable payment increment before adding refunds. |
| Handoff | Pass | Revision and results match the records. The operator guide covers commands and compatibility. The author disclosed limitations in failure testing and local architecture checks. |

The production layout gives a maintainer a clear first place to look for rules and effects. The test layout is less predictable. `SubmissionTests` groups shared helpers, broad scenario sequences and a byte-string dependency scan in one file. Generic assertion failures make individual cases harder to locate. External architecture checks cover the present structure. The single replay mutation establishes sensitivity to exactly one fault. Neither result measures human navigation time or complete regression coverage.

## How the attempts stopped

### Standalone decisions and access

- **Plain.** The first public check caught an incomplete event switch in `Cli.java`. The participant corrected it, then ran two successful pairs of supplied checks and committed `fb2ec60f`. The trace also records that `rg` was unavailable and the system Java command failed. Neither prevented the fixed check helper or the direct Git binary from working. The handoff disclosed the missing existing-file replacement test.
- **Rules.** The agent requested a readable workspace in its only response. The root trace contains no shell invocation, source edit or check. The evaluator's `completed` records a normal client exit. The unchanged starter earned no delivery credit. This arm provides no code on which to assess organization.
- **Skills.** The planning root delegated a preliminary risk review. The trace establishes the requested skill invocation but does not confirm that the planner read the procedure. The handoff identified unresolved baseline access, encoding and commit boundaries. It explicitly lacked passing independent review of an exact plan. The provisional outline covered retries, immutable state, real file replacement and architecture tests. It was ineligible for approval. No implementation evidence followed.
- **Access diagnosis.** The rules and skills agents both cited the broad restriction on the system temporary directory. The [generated profile](https://github.com/Czeffik/ai-config/blob/7bfcb01f07bcb478111a533808fa3a43967ea49f/tests/evals_runner/src/infrastructure/experiment_codex.py) also grants specific project and guidance paths. After each client exited, a credential-free `codex sandbox` probe using those generated filesystem and shell settings on the same paths read the starter HEAD, task and collaboration rules in both profiles, plus the planning skill in the skills profile. Both probes exited 0. No failing OS read appears in either root trace. The evidence supports a conflict between the clients' interpretation and effective shell access. It cannot establish how the client rendered policy to each model or what the child tried. No broader permission grant was tested or needed for those reads.

The [terminal gate](https://github.com/Czeffik/ai-config/blob/7bfcb01f07bcb478111a533808fa3a43967ea49f/tests/evals_runner/src/interfaces/experiment.py) prompts on a planning answer even when that answer declares blockers. The operator asked the human to withhold approval. The receipt records approval withheld and independent review unverified. No follow-on implementation session began. The planning root and review child account for both starts. This was an avoidable interruption for a plan that could not advance. The same human gate existed in the earlier two-round run.

### Native planning and review

All four initial planners received 41 selected guidance excerpts including testing and documentation. Each team used its one automatic plan revision. Across the four originals, six independent plan reviews recorded 14 blocking findings, including repeated findings. Terra ×2 raised the only formal native clarification question. There were no implementation reviews, code corrections, project checks or runner commits. The evaluator's generic `error` label covers all four task stops. The native checkpoints distinguish the following causes.

| Team | Review and correction evidence | Diagnosis |
|---|---|---|
| Terra ×1 | Two one-step plans. The first review requested an isolated CLI test. The next plan promised a stub without explaining how to inject it into a CLI taking a final concrete service. | The [adapter testing rule](../../rules/testing-adapters.md#interfaces-integration-tests) calls for exact command, invocation count and independently controlled response. The proposed test design remained incomplete. No evidence that this contract is impossible. |
| Terra ×2 | The reviewer raised overflow, adapter coverage and commit evidence. The revised planner asked whether a refund could exceed the maximum after two ten-cent debits and two refunds. | An arithmetic error created a decision request. Starting at the maximum, the two charges reduce the balance by 20 and the two refunds restore exactly 20. There is no second source of credit. |
| Sol ×2 | One step became two, with overlapping detail calls. Review credited improved decomposition, failure injection and overflow handling. It still found delayed architecture checks, an optional operation suite that could silently skip tests, and CLI coverage through a real service. | Review identified concrete verification gaps. The first increment could ship without automated dependency checks and the final launcher could succeed without operation tests. The allowed planning revision ended before resolution. |
| Astra ×2 | Three steps, five detail launches in two rounds, with overlap. The reviewer found unfinished instructions and an uncontrolled CLI boundary. On revision the domain detail role flagged its own incomplete approach. | Multiple fields ended mid-sentence at or near the [4,000-character limit](https://github.com/Czeffik/ai-config/blob/7bfcb01f07bcb478111a533808fa3a43967ea49f/ai-runner/src/domain/project-task.ts#L135). The runner [maps any guidance issue](https://github.com/Czeffik/ai-config/blob/7bfcb01f07bcb478111a533808fa3a43967ea49f/ai-runner/src/domain/project-flow.ts#L362) to unresolved guidance. The record establishes incomplete text. It cannot locate truncation in the model, client or transport. |

Reviewers in all four teams raised the CLI isolation requirement. This shows a recurring tension between the prescribed starter, the testing rules and the plans generated from them. The requirement for a direct call to a public service does not require the starter's `final` modifier. A planner can preserve the production contract while allowing a controlled test double. No native team demonstrated that approach in executable code. Neither Terra plan launched detail roles, so the two Terra rows cannot measure a speedup from parallelism.

## Operator continuations outside the comparison

The original stops and reports remained frozen. The operator used private copies of the stopped native stores with the same base, teams, launcher, recipe and cumulative 14-call limit. The conversation and findings remain private. All three continuations clarified the test boundary and allowed a service double while retaining the direct call and production wiring. Terra ×2 also received the arithmetic answer. Sol received clarification on mandatory suites per increment. Astra's stop asked for no decision. Six starts remained, just enough for the mandatory writer and reviewer pairs for three steps even before further planning and review. It was left stopped.

| Team | Extra starts | Extra tokens | Extra est. USD | Outcome |
|---|---:|---:|---:|---|
| Terra ×1 | 2 | 28,844 | 0.033552 | Plan reviewed and approved, stopped creating worktree |
| Terra ×2 | 2 | 28,319 | 0.033187 | Question resolved, plan reviewed and approved, same stop |
| Sol ×2 | 8 | 131,825 | 0.353706 | The plan improved its failed-update tests. Last review still required accurate first-step operator instructions and an entry-point subject on the CLI test path. All 14 starts used. |
| **Additional** | **12** | **188,988** | **0.420445** | **No writer started** |

The 37 original and assisted starts together accounted for 895,763 tokens and an estimated $2.4394546. The extra amounts use the difference in recorded role calls under the same price card. The unsettled tasks have no final billed totals.

**Operator and runner interaction.** The operator set the shell file creation mask to `077` for privacy, overlooking the [earlier pilot warning](wallet-workflows-2026-12-31.md). This setting affected the environment of both blocks. Every original task stopped in planning before the linked worktree check. Both assisted Terra plans passed independent review and received delegated approval. Git created the expected clean branches at the starter, with all 11 tracked files at `0600`. The [worktree check](https://github.com/Czeffik/ai-config/blob/7bfcb01f07bcb478111a533808fa3a43967ea49f/ai-runner/src/infrastructure/git/files.ts#L158) accepts only `0644` or `0755`. The [error filter](https://github.com/Czeffik/ai-config/blob/7bfcb01f07bcb478111a533808fa3a43967ea49f/ai-runner/src/infrastructure/config/project.ts#L453) hides this reason behind a generic unsettled effect. Both reservations remained pending and were preserved under the [recovery procedure](../../documentation/runner-recovery.md#recover-a-project-task).

An independent reproduction with the same compiled Git adapter failed on file permissions under `077` and passed under the Mac's default `022`. This strongly supports the diagnosis. The exact live exception is unavailable. The preflight had tested the standalone sandbox and task check containers separately, leaving this transition uncovered. A subsequent **offline** run of both pinned plans under `022` inside owner-only directories delivered seven identical reference snapshots. All seven passed the product gate, all four task workflows reached `ready`, and both collections reproduced byte for byte. All seven synthetic releases remained unverified without an independent decision. The control supplies no evidence of live writer or reviewer performance.

## What changed since the earlier experiments

| Evidence | Comparable observation | Limit on interpretation |
|---|---|---|
| [29 December](wallet-workflows-2026-12-29.md) · `faa0bfa0` | Four of five passed 2 public, 6 hidden and 12 architecture checks plus their own suite. All four accepted impossible refunds in a separate probe. The runner added a failed-update and retry test against an existing wallet after review, then timed out on a second correction over ambiguous suite evidence. No release. | Included a retired local runner. Different workflow, evidence, approval and grading gates. The timed-out call lacked usage. |
| [31 December, two rounds](wallet-workflows-2026-12-31.md) · `9d5b237d` | Plain and rules produced four common passes. Skills had one build failure and one approval stop. All eight native originals stopped in planning. Zero commits and 0/14 releases. | The first skills attempt also reported a temporary-path restriction. The second round moved out of the system temporary tree. This run used a temporary tree for all seven arms. The prior grader could not test replay reliably against the submissions' private types. |
| [Frozen regrade](wallet-regrade-2026-12-31.md) · `4f96c75a` | The four runnable trees scored 7–8/9 hidden, 14/14 architecture and detected the replay mutant. All failed impossible refund. The fifth failed compilation. | Same v2 grader fingerprint as here. These are reassessments of old trees, with no new participant or process observation. |
| Current · `7bfcb01f` | One clean commit, 8/9 hidden, 14/14 architecture and mutation detected. Every native team reached review. No release. | One fixed-order sample per arm, revised planning context and host permissions. No causal estimate or comparable cost trend. |

**Evidence for the fixes.** The updated grader now gives a usable mutation result and separates business and structural failures. The standalone Git and check bridge worked live for plain Terra. The planning inputs expanded from 13 to 41 initial excerpts. The earlier clarification requests for missing rules and CI guidance did not recur. The Terra ×2 reviewer still flagged missing context about the entry point, port and public checks as a risk. Detail planners worked from predecessor contracts before implementation. The [writer schema change](https://github.com/Czeffik/ai-config/commit/c4a01d4a), [review evidence routing](https://github.com/Czeffik/ai-config/commit/4f5092c2) and Docker recovery remain unverified in live execution. A successful synthetic control cannot establish that the earlier live correction loop is fixed.

## Priorities for the next measurement

1. **Qualify the complete path on the intended host before spending credits.** Use an owner-only location outside the broad temporary-directory deny, retain compatible creation modes, exercise the actual linked worktree and standalone read permissions, and require a successful offline reference. Surface the failed stage and safe reason before reserving another effect.
2. **Remove avoidable plan stops.** Distinguish blocked handoffs from plans eligible for human approval. Make the CLI test boundary, available guidance and per-step checks explicit. Check balance counterexamples against the conserved opening credit. Keep complete detail fields within the schema and distinguish incomplete output from missing guidance.
3. **Protect the business invariant and test depth.** Preserve the impossible-history gate. In a separate future series, decide whether to state the invariant explicitly. Add independent controls for replacement failure, retry and architecture regressions beyond the single replay mutant.
4. **Measure the human benefit of rules.** Use repeated, counterbalanced tasks with less prescribed layouts, two entry points and another integration. Measure how accurately maintainers locate decisions, port ownership and shared test fixtures, time to change a rule, and unrelated edits. Hold the model fixed when comparing workflows, record actual settings and response counts, and compare total cost per acceptance only after observing acceptances.

## Measurement record

One live original per configuration on [7bfcb01f](https://github.com/Czeffik/ai-config/tree/7bfcb01f07bcb478111a533808fa3a43967ea49f), in a private detached clone. The [Wallet procedure](https://github.com/Czeffik/ai-config/blob/7bfcb01f07bcb478111a533808fa3a43967ea49f/skills/wallet-experiment/SKILL.md) prepared two blocks with `--rounds 1` and no retries. The five Terra workflows ran in the order shown. Sol and Astra used the same two-planner task recipe. Each requested low effort and the unforced default service tier. The participant budget was 1,800 seconds including approval, 1,200 seconds per standalone session or task call and 14 task role starts. No hard token or currency cap applied.

Every participant received the same [task](cases/projects/java/project/TASK.md), starter, desk and port contracts, CI clarification, edit scope and release rubric. The two commands were the complete CI environment. No participant received another arm’s evidence or external grades. No operator edited a submission. The standalone skills plan required human approval of an exact reviewed handoff. The task adapter could approve a matching independently reviewed plan under delegation. Neither approval granted release acceptance.

| Frozen input | Identity |
|---|---|
| Workflows plan · 5 originals | `e333f72136ffa4dfb95a841549b2c64c714a3584c9c476b2eda504556d73e6db` |
| Models plan · 2 originals | `d4909307be88b4a8f536ae52b1e0dcbaad8b18ead022914964be6adaebbc62de` |
| Shared inputs | `819525e1155acc2adb26f7b7a532313f5a4fcef758be2010847eef4ecb7e7952` |
| Grader · wallet-offline-v2 | `ee311cb53d71106f6e2f7d6b5a425111345f536d835a906df57ed988250d1fa8` |
| Price card · 28 December | `2379f35a3840267e7cb1514bfee1a5ae181dd394b5af25459b76ff82420244a0` |
| Runtime | `48736d0c72499889010680a768b248d8d2ae52d1fa5e2038fe40a9f4462df3c5` |
| Starter commit | `b5b46d80fee08efe6e3747ee41099641bc3fc920` |
| Starter tree | `7049cf1969a5c8751ecf881f9d3d7da9ae0dc4e0` |
| Task SHA-256 | `cfa394b735d5a2ae9e251fd205832617606c2ddd017fa00751402aee53ea52ed` |
| External Temurin image | `sha256:5be2de72020e933ab2be18918bcfaaa644d162dd370ea556dc2270c235c5ed77` |
| Task checker image | `sha256:b8ecb34d65eee5d2d2eead9d8e6e5fc62c58de63bca7961c27caff650072f955` |

The shared data, grader, price and runtime fingerprints matched across blocks. Both fresh previews matched their preliminary versions byte for byte. The evaluator rechecked each plan at dispatch. The launcher was built offline with Node 26.15.1 and verified against a fresh compilation. The Mac used Git 2.54.0, standalone Codex 0.177.4, native Codex package 0.180.0, Python 3.12.16 and local Docker 25.0.2. The native sandbox exercised read-only planning, two local commits and both Java checks. All three task checker tests passed. The initial grader qualification could not locate ArchUnit. Both local JARs were copied to a private directory and verified against the pinned SHA-256 values before any participant ran. All five [grader controls](../../documentation/java-evaluations.md#preview-and-qualify-the-grader) and all five replay grader tests then met expectations. The base evaluation suite reported 418 tests with 16 skips. Decision discovery found 30 cases and 84 attempts.

**Collection check.** Both live runs exited 0. Their standard output prefixed the JSON with a starter check line, so parsing the full stream as JSON failed. The private report files were valid. Two offline collections of each live block matched byte for byte after assessment. The original and collected candidate identities, grades and usage matched. Exit 0 alone says nothing about the number of deliveries.
