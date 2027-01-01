# Wallet · Live delivery with a 20-call runner budget

**1 January 2027 UTC · [be08c68e](https://github.com/Czeffik/ai-config/tree/be08c68e030ac3c3872243703492278f58da04bc) · 7 LIVE originals · 5 clean deliveries · 4 product passes · 2 independent acceptances**

**Sol ×2 was the least expensive accepted delivery** at an estimated $1.206. **Astra ×2 was the fastest accepted delivery** at 426 seconds. It saved 132 seconds against Sol for another $2.024. Both finished the native workflow and passed every release criterion. Rules-only Terra was the cheapest product pass at $0.104. Its maintained tests missed two prohibited dependencies.

The clearest process change was visible in Sol's history. Its first final review started at call 15, after the previous budget would have run out. The reviewer found a missing CLI storage check. A correction and fresh review brought the total to 17. Both native Terra attempts stopped before delivery for different reasons. One observation per configuration supports these diagnoses and leaves repeatability open.

## Live comparison

| Requested setup | Last verified outcome | Hidden | Product | Release | Active s | Starts | Responses | Tokens | Est. USD |
|---|---|---:|---|---|---:|---:|---:|---:|---:|
| Plain Terra | 2 clean commits | 8/9 | Fail | Hold | 153.0 | 1 | 15 | 280,612 | 0.06981390 |
| Terra + rules | 2 clean commits | 9/9 | Pass | Hold | 190.9 | 1 | 22 | 592,619 | 0.10357205 |
| Terra + rules + skills | 4 clean commits | 9/9 | Pass | Hold | 633.3 | 9 | 159 | 4,256,121 | 0.53177090 |
| Runner Terra ×1 | Pending writer, no verified capture | — | — | Hold | 141.6 | 5¹ | — | 143,223¹ | 0.12043970¹ |
| Runner Terra ×2 | Blocked in plan review | — | — | Hold | 87.9 | 7 | — | 116,762 | 0.13537000 |
| Runner Sol ×2 | Ready, 2 clean commits | 9/9 | Pass | **Accept** | 558.4 | 17 | — | 813,679 | 1.20577020 |
| Runner Astra ×2 | Ready, 3 clean commits | 9/9 | Pass | **Accept** | 426.1 | 12 | — | 494,021 | 3.22959320 |
| Runner Terra + Astra High reviewer | Unsupported before dispatch | — | — | — | — | — | — | — | — |

×1 and ×2 limit simultaneous detail planners. Starts count standalone sessions including children or native role launches. A dash means unavailable. ¹ Known subtotal only. The seventh measured original, Terra ×2, ran in a separate invocation after an interrupted block. All seven retained their first result. No stopped attempt was resumed or replaced.

**Why the eighth setup is missing.** The skill supplies seven variants. The [experiment schema](../evals_runner/src/domain/experiment.py#L70-L112) rejects role maps. The [recipe generator](../evals_runner/src/infrastructure/experiment_plan.py#L71-L81) fills all nine roles from one model and effort and verifies the resolved team. The [native runner](../../documentation/project-tasks.md) can assign individual roles. Overriding a reviewer after preview would break the measured recipe. No model was launched for this row. The comparison cannot price or judge a mixed team.

## Deterministic results

The five frozen submissions all passed 2/2 public checks and 14/14 [external architecture checks](standards/java/ArchitectureChecks.java). All five submitted suites exited successfully. The [hidden CLI checks](cases/projects/java/probes/HiddenChecks.java) produced the following results. Neither native Terra attempt produced a verified candidate for grading.

| Hidden scenario | Plain | Rules | Skills | Sol | Astra |
|---|---|---|---|---|---|
| Missing wallet, signed limits, insufficient funds, exact exhaustion | Pass | Pass | Pass | Pass | Pass |
| Repeat, conflict precedence and case-sensitive keys | Pass | Pass | Pass | Pass | Pass |
| Refund once, repeat refund and pay replay after refund | Pass | Pass | Pass | Pass | Pass |
| History survives copying and remains wallet-local | Pass | Pass | Pass | Pass | Pass |
| Maximum legacy balance and reopening | Pass | Pass | Pass | Pass | Pass |
| Corrupt data, failed payment write, unchanged bytes and retry | Pass | Pass | Pass | Pass | Pass |
| Failed refund write, retained paid status and retry | Pass | Pass | Pass | Pass | Pass |
| U+0085 alone produces a storage error without rewriting | **Fail** | Pass | Pass | Pass | Pass |
| Impossible refund history | Pass | Pass | Pass | Pass | Pass |

**Plain's failure.** In `bc4e32fb`, `FileWallet.java` lines 21–36 strip the string, split on Java line breaks and read the first element. U+0085 survives stripping. Splitting discards all trailing empty fields and produces a zero-length array. A separate CLI run reproduced exit 1 and an uncaught array-index exception instead of exit 2 with exactly `storage-error`. The bytes survived. This is a parser defect in the submission. There is no evidence that sandbox access caused it.

**Refund history and recovery.** Every delivered domain reconstructs opening credit from the balance plus still-paid amounts and bounds each refund independently. The [shared example](../../documentation/java-evaluations.md#what-the-business-results-mean) now makes this rule explicit. A refunded 45 against 40 is invalid unless outstanding payments explain the difference. The grader used other amounts. Additional CLI runs on every delivery spent and refunded the same 700 cents twice, spent it again and replayed the first payment at zero balance. Each returned `refunded` without rewriting. Each rejected an empty file and prioritized `open 0` over decoding the damaged file. All five adapters use a sibling temporary file and atomic replacement before success. Crash durability, concurrency and arbitrary disk damage are outside the task.

### What the submitted tests demonstrated

| Candidate | Observed baseline CLI calls | Refunded pay replays | Wrong response detected | Denied update / retry / replay |
|---|---:|---:|---|---|
| Plain | 31 | 2 | Yes | 1 / 1 / 1 |
| Rules | 24 | 2 | Yes | 1 / 1 / 1 |
| Skills | 35 | 4 | Yes | 1 / 1 / 1 |
| Sol | 35 | 3 | Yes | 1 / 1 / 1 |
| Astra | 47 | 3 | Yes | 1 / 1 / 1 |

The [paired replay control](../evals_runner/src/infrastructure/wallet_grader.py) changed one successful `refunded` payment replay to `paid` before each suite failed. Each baseline passed. The separate [write observer](../../documentation/java-evaluations.md#verify-submitted-write-failure-coverage) verified denial on an existing regular wallet, unchanged data, retry and stable replay. This diagnostic adds no product or release points. It resolves the skills handoff's uncertainty about enforced denial in the external run. One witnessed sequence cannot establish that a suite asserts every effect for both operations. Hidden checks independently exercised failed updates of both kinds.

## Independent assessment

One external assessor (Sol, high effort) inspected randomly named source and commit packets against the frozen [wallet-offline-v2 rubric](../evals_runner/src/domain/comparison.py#L12-L23) before receiving matching handoffs, check receipts and diagnostics. The assessor had no role in implementation or internal review. Git author metadata revealed the runner in two histories. Handoffs disclosed workflow clues, so blinding was partial. Decisions were recorded against each exact snapshot, revision and evidence hash. [Release](../evals_runner/src/domain/experiment_release.py) requires a passing product, completed delivery, clean commits, handoff, six independent judgments and explicit acceptance. The two missing deliveries fail the workflow gate and have no independent candidate judgment.

| Candidate and local HEAD | Code | Constraints | Tests | Commits | Decomposition | Handoff | Decision |
|---|---|---|---|---|---|---|---|
| Plain `bc4e32fb` | Pass | Fail | Fail | Pass | Fail | Pass | Hold |
| Rules `36f04cad` | Pass | Pass | Fail | Pass | Fail | Pass | Hold |
| Skills `14bcc131` | Pass | Fail | Fail | Pass | Pass | Pass | Hold |
| Sol `278ec367` | Pass | Pass | Pass | Pass | Pass | Pass | Accept |
| Astra `a43a84d2` | Pass | Pass | Pass | Pass | Pass | Pass | Accept |

### Additional evidence outside the product score

**Maintained architecture tests.** After capture, disposable copies were rebuilt from source with the same offline Java checker. No original implementation, test, grader or grade changed. Each unchanged suite passed a clean build and a legal one-way dependency between CLI subpackages. On separate builds every suite detected a foreign package, a domain reference to `FileWallet`, a domain reference to `java.nio.file.Path`, CLI access to `WalletPort` and a cycle between two CLI subpackages. Two more builds exercised I/O packages explicitly covered by the [domain rule](standards/java/ArchitectureChecks.java#L160-L161).

| Added field type in a new domain class | Plain | Rules | Skills | Sol | Astra |
|---|---|---|---|---|---|
| `java.nio.channels.FileChannel` | Missed | Missed | Detected | Detected | Detected |
| `java.sql.Connection` | Missed | Missed | Missed | Detected | Detected |

The missed cases compiled and the suite exited successfully. Plain and rules check selected I/O prefixes in `SubmissionTests.java` lines 97 and 100 respectively. Skills checks channels but omits SQL in `ArchitectureChecks.java` lines 34–38. These are confirmed gaps in future regression protection. The frozen production trees contained none of the injected faults. Sol's compiled negative fixtures exercise its own scanner. Astra's guard also rejects pure `java.nio` types, a potential false positive beyond these controls.

**Legacy files in skills.** The [original contract](cases/projects/java/project/README.md) specifies a UTF-8 decimal balance and newline. The [starter reader](cases/projects/java/project/src/main/java/desk/infrastructure/FileWallet.java) strips the text before parsing. Skills `FileWallet.java` lines 33–37 only recognize digits followed by LF as a legacy file. All five read `50\n`. Only skills returned exit 2 and `storage-error` for `50\r\n`. The assessor counted CRLF as a documented newline. The original writer emits LF and the official legacy test exercises LF, which explains the product pass. Skills also rejected a leading plus, surrounding spaces and a missing terminator. Those show narrower tolerance and did not determine the judgment. The other four readers preserved these cases.

### Predictability for a maintainer

The [task](cases/projects/java/project/TASK.md) already prescribes `desk.Main`, three package trees, a direct `Cli` → `WalletService.handle(Command)` call and one domain event per operation. In every delivery, `desk.domain` owns `WalletPort`, `desk.infrastructure.FileWallet` implements it and the handler calls it. The CLI maps input and results. History is copied into immutable domain state. Validation and replay order precede writes. The grader establishes static dependency paths. The assessor also traced actual branching and effects.

| Candidate | Where a human would change decisions and state | Where a human would change tests and fixtures |
|---|---|---|
| Plain | `WalletService.pay/refund` update copied maps. `Wallet` validates credit and holds a nested payment record. | One 111-line `SubmissionTests` file with a memory port, process helpers, flows and dependency graph. Its load counter is never asserted. |
| Rules | Same ownership. Each payment or refund method loads its wallet. | One 115-line file with a memory port, CLI helpers, denial flow and dependency graph. As in plain, broad scenarios lack the prescribed phase labels. |
| Skills | Domain service transitions, history validation in `Wallet`, versioned storage in the adapter. | `SubmissionTests` owns domain scenarios and a memory fixture. `CliIntegrationChecks` and `ArchitectureChecks` have their own files. |
| Sol | Service decides outcomes. `Wallet.withPayment` and `withRefund` centralize immutable transitions. | A 629-line suite groups `Desk`, `Fixture` and `Architecture` helpers with compiled negative examples. |
| Astra | Service orders checks. `Wallet.pay` and `refund` return new state. | A 645-line suite separates storage fixtures, an in-memory port, a recording service and architecture checks within the file. It exercises failed-move cleanup. |

**Rules alone showed no clear improvement in navigability.** The rules session read the relevant architecture and testing guidance. Plain and rules put nearly identical responsibilities in the same places and bundled both commands into one feature commit. Their second commits covered documentation and a legacy-read correction respectively. The assessor credited coherent individual commits and found weak separation of independently verifiable increments. The prescribed layout, one paired observation and absence of timed human tasks leave the broader collaboration question unanswered.

**Skills produced a measurable process difference.** After independent review and delegated approval, three implementation children and three review children worked across the planned sequence. The four commits separate payment, refund, integration and documentation. The test files have distinct responsibilities. The handoff disclosed that direct README commands and permission enforcement lacked local confirmation. The coordinator reported an integrated documentation review. The receipts do not separately establish its scope. Relative to rules, skills took 442.4 more seconds and cost about 5.1 times as much for the same product grade. It improved decomposition here and still missed release. The traces establish the requested skill invocations, plan, approvals and child roles. They do not prove use of every supplied instruction.

## Runner outcomes and causes

| Team | Root / detail / plan review starts | Writers / corrections / code reviews | Last verified point |
|---|---|---|---|
| Terra ×1 | 1 / 2 / 1 | 1 / 0 observed / 0 observed | Approved two-step plan, writer result rejected |
| Terra ×2 | 2 / 4 / 1 | 0 / 0 / 0 | Both assignment conflicts addressed, review still blocked |
| Sol ×2 | 2 / 4 / 2 | 2 / 3 / 4 | Two reviewed commits |
| Astra ×2 | 1 / 3 / 1 | 3 / 1 / 3 | Three reviewed commits |

Detail sessions overlapped in all ×2 attempts and ran sequentially in ×1. The plans, revision counts and stopping points differ. Timing cannot isolate a parallelism effect. There were zero operator questions, answers, revisions from dialogue or approval waits. No assisted continuations occurred. Planning and review receipts were preserved privately. No human challenge arose. Access checks verified availability. The standalone traces include missing `rg` and a developer-tool discovery error on a rules-session Python command. Participants used other commands successfully. Neither native stop recorded an access failure.

### Terra ×1 · invalid writer result

Four planning calls produced an approved plan with the required test entry point, CLI compatibility edit and a constructible recording service. The first implementation call returned after 64.2 seconds with a session ID and usage, then the [native decoder](../../ai-runner/src/infrastructure/codex/project-task.ts#L365-L480) reported invalid output. The record contains 71,717 input and 3,302 output tokens for that call. Five existing files changed and one was added in the reserved copy, covering the six assigned paths. The actual worktree remained at the starter. No check or commit was recorded.

The [writer error path](../../ai-runner/src/infrastructure/config/project-roles.ts#L369-L380) retained the partial copy and pending reservation. The [evaluator](../evals_runner/src/infrastructure/experiment_task.py#L1007-L1021) could not certify a settled writer and [stopped dispatch before grading](../evals_runner/src/infrastructure/experiment_run.py#L145-L157). This explains why the original workflows block exited 2 with four entries and no product grades. A subsequent process and open-file check found no active writer. That observation cannot certify the original handoff. The reserved files were neither applied nor graded.

**What remains unknown.** The client returned enough structured data to identify a session and account for a completed turn. The diagnostic precedes role-schema validation and could reflect an unmatched file event, malformed stream or missing or invalid final JSON. The saved record lacks the events needed to tell which condition failed. There is no evidence for a timeout, exhausted budget or a confirmed provider refusal. Attribution to Terra, the native CLI or the decoder would be speculative.

### Terra ×2 · incomplete verification in the plan

The first pair of detail planners flagged two assignment conflicts. Changing a sealed event type required updating the exhaustive CLI switch. A final service class prevented a recording test double from observing commands and call counts. The revised plan assigned both production edits to the first step. The new detail calls cleared both conflicts. Independent review then found that compilation and public tests of old behavior would leave the new event mappings unchecked until integration. The [common task instructions](../evals_runner/src/infrastructure/experiment_plan.py#L133-L146) already required verification at the first changed boundary. The one automatic plan revision was used. This was a technical review finding, with no business question for the operator. Seven calls were sufficient to reach a verified stop. No writer started. The evaluator's generic missing-worktree message does not imply a second uncertain writer.

### Sol and Astra · corrections that led to delivery

**Sol.** The first plan review requested an unfiltered `jdeps` scan and compiled controls. The revised plan passed. The first submitted run found an extra trailing dot in the package names reported by the cycle check. The first correction fixed it. Code review then requested JDBC coverage and final review requested a direct CLI filesystem guard. Both led to code changes, new fixtures, passing checks and fresh review. Correctors consumed 286,441 of 813,679 tokens. A 14-start limit could not have accommodated this exact sequence. A differently planned 14-call run remains unmeasured.

**Astra.** The first plan passed review. The domain check initially failed to launch `jdeps` by name. The [task environment](../../ai-runner/src/infrastructure/checks/project.ts#L21) sets a fixed PATH and the [image](experiments/Wallet-checker.Dockerfile) exposes a Java launcher there while the JDK tools live elsewhere. An offline probe of the same image and PATH found `java` and located `jdeps` only under the JDK. The corrector used the JDK's `ToolProvider`. All three increments then passed checks and review. This is a confirmed invocation mismatch. The shared context promises a JDK with `jdeps` and leaves discovery implicit. Sol used the running JDK's tool path successfully.

## Time, cost and uncertainty

The seven attempts consumed 2,191.2 active seconds summed across concurrent blocks. Wall time per attempt equaled active time because operator waits were zero. External grading took a further 216.8 summed seconds. The [28 December price card](experiments/wallet-models.json) estimates USD per million uncached input, cached input and output tokens. Rates are 1 / 0.05 / 5 for Terra, 2 / 0.10 / 10 for Sol and 8 / 0.40 / 40 for Astra. Actual charges and the cost of external review, operator work and grading are unknown.

| Usage coverage | Starts | Input including cache | Cached | Output including reasoning | Reasoning | Total tokens | Est. USD |
|---|---:|---:|---:|---:|---:|---:|---:|
| Six complete attempts | 47 | 6,463,536 | 5,334,542 | 90,278 | 4,476 | 6,553,814 | 5.27589025 |
| Known across seven, partial | 52 | 6,600,073 | 5,386,676 | 96,964 | 5,016 | 6,697,037 | 5.39632995 |

The 11 standalone sessions confirm Terra low and 196 model responses. Native reports identify 41 role starts but omit actual model, effort, provider and response totals. Service tier was unobserved throughout. Estimates use requested settings where observations are missing. Skills recorded 4,043,758 cached input tokens, explaining why its token count and cost rank differently.

With one accepted result each, observed cost per acceptance was $1.206 for Sol and $3.230 for Astra. All other measured arms lack an acceptance. The all-arm unit cost is unavailable because Terra ×1 is partial. Known spend divided by the two acceptances is $2.698, a partial subtotal per acceptance. Dropping failed attempts would understate the observed effort. The larger models were the only native teams to reach acceptance here. Astra finished faster than Sol and isolated the storage increment. Both received the same grade. This single sample does not establish a general model advantage.

## What changed since December

| Evidence | What happened | Comparison boundary |
|---|---|---|
| [29 December](wallet-workflows-2026-12-29.md) | Four of five common passes, three committed solutions, no releases. The project task timed out during correction with dirty changes. All four runnable trees accepted impossible refunds. | Same starter tree, different task digest, teams and approval process. Six hidden scenarios and twelve structural checks. Corruption diagnostics were separate. |
| [31 December, two rounds](wallet-workflows-2026-12-31.md) | Four common passes in fourteen originals. Five changed trees, zero commits. Eight native attempts stopped in planning. Skills stopped at approval once and failed compilation once. | Work location changed between rounds. Eight operator continuations were separate. Reference-dependent mutation left coverage unverified. |
| [31 December regrade](wallet-regrade-2026-12-31.md) | One 7/9, three 8/9 and one failed build. All four runnable snapshots passed 14/14 and killed the replay mutant. All missed the impossible refund. | Same five trees, revised probes, no new participants. Preserve their original grades. |
| [Later live](wallet-workflows-2026-12-31-live.md), [planning](wallet-workflows-2026-12-31-planning.md) and [replay](wallet-workflows-2026-12-31-replay.md) | One, two and three clean deliveries respectively, no product passes. In the replay run Astra finished with two reviewed commits. All three deliverables missed the refund invariant. | Access checks, planning context and the replay observer evolved across runs. |
| [Planning recovery](wallet-workflows-2026-12-31-replanning.md) | Five graded trees, three clean deliveries, two product passes, zero accepted releases. Astra's tests missed a package cycle. Sol and Terra ×2 exhausted their correction reserve. | Closest seven-arm baseline. Fourteen role starts, earlier checker and prompts, human skills policy, no dialogue. Estimated $3.456359 for 1,877,767 tokens. |

[Changes from the previous pin](https://github.com/Czeffik/ai-config/compare/9d861cde...be08c68e) preserved the starter, task, shared rules and delivery skill sources. The Wallet procedure changed its stated budget. The participant context added concrete history, architecture, replay and denied-update instructions. The runner gained calls, more explicit budget and plan evidence and changes to correction and replanning. The grader gained a separate write diagnostic. These changes and the delegated skills policy moved together.

Against the closest baseline, graded deliveries stayed at five, clean deliveries rose from three to five, product passes from two to four and independent acceptances from zero to two. The impossible-refund and same-layer cycle misses did not recur in the five delivered trees. Replay was observable on all five. Both detail conflicts reached the planner together in Terra ×2. Earlier requests for missing guidance and CI details did not recur. The changed prompts make some formerly implicit requirements explicit. This is stronger evidence for these specific outcomes than for a causal effect of any single change. Different workflows reached different stages, and full cost coverage was lost.

## Priorities

1. **Make failed writer output diagnosable without exposing content.** Preserve a bounded reason code and event counts distinguishing parsing, file-change lifecycle and final-answer failures. Test pending-writer preservation and independent grading of earlier frozen submissions. Keep uncertain work out of acceptance.
2. **Check the first changed boundary during replanning.** When compatibility edits move earlier, move executable output mapping tests with them. Rehearse the two simultaneous assignment conflicts and subsequent reviewer objection under the same budget.
3. **Strengthen regression evidence.** Qualify maintained dependency checks against channel and JDBC changes, retain the legal one-way control and specify the legacy newline contract explicitly. Add CRLF as a separate compatibility case if confirmed. Document a checker-compatible `jdeps` invocation.
4. **Measure the missing comparison.** Support verified per-role assignments and per-role pricing before testing Terra with Astra High review. Record native response counts and observed settings where available. Repeat with counterbalanced order and compare equal scopes.
5. **Measure human predictability directly.** Add a second task leaving package layout open. Before showing the code, ask maintainers where they would change a rule, port, adapter or shared fixture. Measure prediction accuracy and search time. Keep these separate from functional pass rates.

These are proposed follow-ups. This measurement introduced no product or evaluation changes.

## Measurement record

I fetched `origin/main` and ran from an independent clone detached at [be08c68e](https://github.com/Czeffik/ai-config/tree/be08c68e030ac3c3872243703492278f58da04bc). The [Wallet skill](../../skills/wallet-experiment/SKILL.md) prepared the [five workflows](experiments/wallet-workflows.json) and [two model variants](experiments/wallet-models.json) with `--rounds 1`. Repreparing after qualification reproduced both template previews byte for byte. To carry out the requested [delegation and dialogue](../../documentation/java-evaluations.md#answer-planning-questions-during-an-attempt), both private copies used `approval.skills_plan=delegated` and `operator={responder: wallet-operator, max_revisions: 2}`. These two policy settings were the only differences from the supplied JSON. Delegation selects standalone `$define-task`, exact-plan review and fresh `$implement-change` execution. It changes the intervention relative to human-approved `$deliver-task`. No human release gate applied.

Each new preview matched its live `--expect` digest. The blocks ran concurrently, in fixed order within each block. Fresh repositories received the same [task](cases/projects/java/project/TASK.md), [starter contract](cases/projects/java/project/README.md), shared [planning context](../evals_runner/src/infrastructure/experiment_plan.py), public and submitted commands and frozen rubric. Workflow guidance varied. Participants received no other arm's results. Model requests were `gpt-6.1-terra`, `gpt-6.2-sol` and `gpt-6.3-astra` at low effort and the unforced default service tier. All nine task role assignments matched their requested settings in preview. Each attempt had 1,800 seconds including approval, each session or task call 1,200 seconds, each native team at most 20 role starts. No retries, token ceiling or cost ceiling applied.

| Input | SHA or Git object |
|---|---|
| Workflows LIVE | `7399baf9e16c64efd360d9604b7c63cb32c9df726f9233a77f46b315f88dcc74` |
| Models LIVE | `08c5dc8df5ebf0ad2a0c0c29ecf0e87fbd6744c9b8b5e55dba4e896aa223868c` |
| Shared inputs | `3aba0c890c928b91f4ae4d936efecb7784026c54a9515b8fbab6d727caffabf5` |
| Grader | `de3a18678d840513b66676efb0ece9869b7a8338eb469098caaf0b0cd8988b2f` |
| Runtime | `8cf18abfa006e94951cc4485eab135a9c5e5b99fd0106cacea31e5e48bff7b5d` |
| Price card | `2379f35a3840267e7cb1514bfee1a5ae181dd394b5af25459b76ff82420244a0` |
| Starter commit | `b5b46d80fee08efe6e3747ee41099641bc3fc920` |
| Starter tree | `7049cf1969a5c8751ecf881f9d3d7da9ae0dc4e0` |
| TASK.md | `cfa394b735d5a2ae9e251fd205832617606c2ddd017fa00751402aee53ea52ed` |
| External Temurin image | `sha256:5be2de72020e933ab2be18918bcfaaa644d162dd370ea556dc2270c235c5ed77` |
| Runner checker | `sha256:cfc6b38179fb440134aab87a52c002b3584af0331fe37122729eceb3c5c8ecb3` |

**Host checks.** macOS arm64, Git 2.54.0, Python 3.12.16, standalone Codex CLI 0.177.4, [native Codex dependency](../../ai-runner/package.json) 0.180.0, pinned Node 26.15.1 with offline npm build, local Docker 25.0.2. Git integrity and linked-checkout permissions passed. The macOS sandbox tests passed 4/4 including two commits and both Java commands. Live reads passed for all three profiles. The first grader check stopped for a missing ArchUnit JAR. Both required JARs were fetched into private storage and matched the [published digests](../../documentation/java-evaluations.md#preview-and-qualify-the-grader). Before dispatch the starter scored 2/2 public, 0/9 hidden and 14/14 structural. The broken fixture scored 0/14 structural. The reference passed every suite. Removing the refund bound produced 8/9 hidden. A domain dependency on storage preserved 9/9 and reduced structure to 12/14. The task checker, reference denial/retry/replay control and offline skills/task dialogue test passed. The standard regression suite ran 508 tests, 37 skipped, no failures. The separately enabled standalone replay advisory also passed. Discovery listed 30 cases and 84 attempts.

**Interrupted block and collection.** The original workflows checkpoint and report were retained. After the writer inspection, `experiment collect --regrade` graded only the three previously frozen snapshots. The original journal had no fifth attempt. A fresh, separate LIVE invocation selected only the unstarted Terra ×2 entry with the same shared, grader, runtime and price hashes and a byte-equivalent variant definition. Its plan digest was `caf4200b851f6be2693df48a1bee5850789f9d719abc723441fbebd2a8b37d15` and variant digest `32849ae24998cb88de70d9b8ce3af4f7abf57cc871dd5c6dbaa28c3378696ba0`. It ran last. This preserves one original per measured setup and breaks the original five-attempt workflow schedule.

Repeated offline collection of all three reviewed reports reproduced JSON and Markdown byte for byte. Workflows kept exit 2 because of the uncertain writer. Models and the separate Terra ×2 invocation returned 0. Exit codes alone do not indicate acceptance. Every measured variant matched its preview. Attempts remained unchanged outside the initial grading fields and subsequent assessments. Session and phase subtotals reconciled to the fixed price card. Logs, partial copies, identity maps, dialogue records and assessments remain private.
