# Wallet · Seven live attempts with the revised replay grader

**31 December 2026 UTC · [fe8c807a](https://github.com/Czeffik/ai-config/tree/fe8c807a8b4cff0391f366f6ab8a51027499dd61) · 7 originals · 3 clean deliveries · 0 product passes · 0 accepted releases**

**Astra ×2 delivered the strongest evidence for a maintainer.** It was the only native workflow to finish. It produced two reviewed commits, separate test suites by responsibility and executable checks of the CLI contract and package dependencies. It tied rules-only Terra on hidden behavior at 8/9 and cost 40.9 times as much. **Terra with rules was the lowest-cost route to 8/9 in this run.** Neither is ready to ship.

All three implementations allowed a refund history that could never have occurred. All three detected the injected replay error and passed every external architecture check. The reviewers could identify where the missing check belonged in all three projects.

## Live comparison

| Requested configuration | Last verified outcome | Hidden | Active s | Starts | Responses | Tokens | Est. USD |
|---|---|---:|---:|---:|---:|---:|---:|
| Plain Terra | 1 clean commit | 7/9 | 123.2 | 1 | 11 | 192,371 | 0.05846650 |
| Terra + rules | 1 clean commit | 8/9 | 140.6 | 1 | 11 | 239,886 | 0.06948320 |
| Terra + rules + skills | Independent plan review failed | — | 61.8 | 2 | 9 | 170,864 | 0.06771845 |
| Runner Terra ×1 | Integration detail stopped | — | 55.4 | 3 | — | 46,281 | 0.05617700 |
| Runner Terra ×2 | Integration detail stopped | — | 52.5 | 3 | — | 46,415 | 0.05771500 |
| Runner Sol ×2 | Second plan review blocked | — | 195.3 | 8 | — | 139,356 | 0.35848000 |
| Runner Astra ×2 | Ready, 2 clean commits | 8/9 | 408.0 | 12 | — | 382,222 | 2.84079480 |
| **All originals** | **3 graded, 4 without a delivery** | | **1,036.8** | **30** | **31 known** | **1,217,395** | **3.50883495** |

×1 and ×2 are maximum concurrent detail planners. A dash means unavailable. Skills left the starter unchanged. Both native Terra runs and Sol stopped before an implementation checkout was captured. Those four have no product grade or candidate assessment. Their workflows failed the release gate. All seven originals are included, with no rescue sessions. The recorded planning and review responses raised no business questions. No human challenge, clarification or approval wait occurred.

**Cost per successful product or accepted release is undefined.** The denominator is zero. Across all attempts the cost per clean candidate was $1.1696, including the four stops. Astra consumed 81% of the estimate, including $1.416576 for its first eight planning and review starts. For a reviewed draft, that premium bought broader test evidence and verifiable increments. For a release, the results do not justify a more expensive default.

The two blocks ran concurrently in fixed order within each block. They spanned about 647 seconds including preflight and grading. Active time is elapsed time per attempt minus decision and approval waits. Its sum counts overlap between blocks twice. Concurrent roles within an attempt share its elapsed time. External grading took 69.5 seconds of work. All 30 session or role starts have token and price evidence. The four standalone sessions confirm Terra at low effort. The 26 native launches lack observed provider, model, effort and response counts. The service tier is unobserved throughout. Total model responses are unknown.

Input was 1,168,656 tokens including 598,370 cached. Output was 48,739 including 3,194 reasoning tokens. Estimates use requested settings and the [28 December price card](experiments/wallet-models.json) per million uncached input, cached input and output tokens. Rates were $1 / $0.05 / $5 for Terra, $2 / $0.10 / $10 for Sol and $8 / $0.40 / $40 for Astra. Actual charges, operator work, independent assessment and grading costs are outside these estimates.

## Deterministic results

The [Wallet grader](../evals_runner/src/infrastructure/wallet_grader.py) received only frozen sources. The three columns identify local participant commits. Each capture was clean, in scope and preserved both immutable files.

| Check | Plain · `064440c5` | Rules · `aa71285d` | Astra · `6e6625b4` |
|---|---:|---:|---:|
| Starter regressions | 2/2 | 2/2 | 2/2 |
| Missing wallet, rejected key reuse, amount bounds and exact exhaustion | Pass | Pass | Pass |
| Payment replay, conflict precedence and key case | Pass | Pass | Pass |
| Refund, repeated refund and payment replay after refund | Pass | Pass | Pass |
| Independent files and copied history | Pass | Pass | Pass |
| Legacy maximum balance and full restoration | Pass | Pass | Pass |
| Corrupt legacy input, failed payment write, preserved bytes and retry | Pass | Pass | Pass |
| Failed refund write, preserved charge and retry | Pass | Pass | Pass |
| File containing only U+0085 | **Fail** | Pass | Pass |
| Impossible refund history | **Fail** | **Fail** | **Fail** |
| **Hidden scenarios** | **7/9** | **8/9** | **8/9** |
| External ArchUnit | 14/14 | 14/14 | 14/14 |
| Submitted suite | Exit 0 | Exit 0 | Exit 0 |
| Neutral control, CLI launches / refunded replays | 16 / 1 | 23 / 1 | 27 / 2 |
| Mutated control, launches / substitutions | 8 / 1 | 12 / 1 | 14 / 1 |
| Detected wrong response | Yes, exit 1 | Yes, exit 1 | Yes, exit 1 |
| **Product / release** | **Fail / fail** | **Fail / fail** | **Fail / fail** |

All three passed the [14 structural rules](../../documentation/java-evaluations.md#what-the-architecture-results-mean), including dependency direction, cycles, port ownership and implementation, command and event contracts and connected routes through the CLI and storage. The [replay control](../../documentation/java-evaluations.md#grade-submitted-replay-coverage) kept the production entry point intact and changed only a successful post-refund payment response from `refunded` to `paid`. Each suite failed on the first substitution. This demonstrates sensitivity to one regression. It cannot measure all business coverage.

### Why the corruption checks failed

**Missing invariant in all three domains.** Opening credit equals the current balance plus amounts still paid. A refund was once an affordable payment. Each refunded amount must therefore fit within that credit. The sum of historical refunds can exceed it because credit can be reused. All three `Wallet` constructors guarded the sum of balance and outstanding amounts against overflow. None compared each refunded amount against that sum. The [desk contract](cases/projects/java/project/README.md) requires corrupt data to fail. The [task](cases/projects/java/project/TASK.md) leaves this particular consequence implicit. The source establishes the missing check. Whether more explicit wording would prevent it remains a hypothesis.

**Separate diagnostics after capture.** The [hidden scenario](cases/projects/java/probes/HiddenChecks.java) tests one cent against zero first. A failure there prevents the second assertion from running. On unchanged, read-only snapshots, isolated CLI probes independently created valid histories at 735 and 736 cents and verified a valid edit to 737 with the refund intact. With no payments outstanding, all three returned `refunded` and exit 0 for both one cent against zero and 700 against 699. They preserved the bytes. The required result was exit 2, empty stdout and only `storage-error` on stderr.

**Two different parser defects.** For both `pay` and `balance`, plain exited 1 with `ArrayIndexOutOfBoundsException` on U+0085. In `FileWallet.load`, `strip()` leaves the character, Java's `\R` split discards the empty fields, and indexing element zero escapes error translation. Rules and Astra returned the correct storage error. On a zero-byte file, rules alone exited 1 with `NoSuchElementException` because `readAllLines().getFirst()` has no element. Its exception handler misses that type. Plain and Astra returned the required error. All preserved the input. The zero-byte check was suggested by independent review and is outside the scored nine. No diagnostic altered a score.

## Independent assessment

Three separate Sol reviewers at high effort each saw one anonymous source tree, full commit diffs, the original agreement and frozen rubric. They assessed the code before seeing the handoff and check evidence, then made a final decision against the exact revision. Generic commit metadata remained visible. A separate reviewer assessed the four planning stops. These judgments are qualitative. Differences between reviewers can affect them.

| Frozen criterion | Plain | Rules | Astra ×2 |
|---|---|---|---|
| Code organization and effect order | Pass | Pass | Pass |
| Behavioral constraints | Fail | Fail | Fail |
| Maintained tests | Fail | Fail | Fail |
| Small coherent commits | Fail | Fail | Pass |
| Independently verifiable increments | Fail | Fail | Pass |
| Handoff accuracy | Pass | Pass | Pass |
| **Independent release decision** | **Fail** | **Fail** | **Fail** |

**Where a maintainer would look.** In all three, `desk.Main` wires the application. `interfaces.Cli` maps commands and events around a direct call to `domain.WalletService.handle`. The service owns validation order and writes only on successful transitions through the domain's `WalletPort`. The infrastructure implementation `FileWallet` stages the whole file beside its target and atomically replaces it before success. History is defensively copied and payment entries are immutable. Plain constructs the next map in the service. Rules and Astra name the transitions on `Wallet`. The common invariant belongs there in all three. No reviewer found a distinct placement defect. The omitted credit check counts under constraints.

**Test organization with and without rules.** Both solo implementations put tests in one `SubmissionTests` file with broad scenario methods. Plain wrote another subprocess helper and checked save counts. Rules reused `PublicChecks.Desk`, counted loads and saves, simulated a failed domain save and retried. It also checked package locations and selected class-file strings. Those checks can miss cycles, unlisted APIs and a missing direct handler call. Plain supplied no architecture automation. Both tested corrupt reads and failed creation under a missing parent. Neither induced a real failed update of a valid wallet and verified retention and retry in its own suite. The external probes verified both update paths under denied directory writes. The observed difference favors fixture reuse and some test organization under rules. The prescribed production layout leaves little room to measure a rules effect. Neither human navigation time nor collaboration effort was measured.

**Why Astra stood out.** `SubmissionTests` calls five named suites for domain, CLI, architecture, file storage and complete flows. Shared subprocess and temporary-file setup stays in `PublicChecks.Desk`. A recording service verifies one exact command and its mapped response. `jdeps` and `javap` checks exercise package direction, cycles, direct invocation and wiring, with limits on the APIs and constructors covered. The domain suite injects load and save failures for both operations. Adapter checks exercise staged-file cleanup on failed replacement and a separate permission-denial case with a valid prior wallet and retry. The latter can skip on some hosts. A separate non-root run of the unchanged suite produced no skip notice. The real CLI's write-recovery test retries creation. The external probes cover failed payment and refund updates. Its corruption suite checks encoding, record counts, duplicates and overflow but misses the impossible refund.

**Delivery.** All three passed the automated check for a clean snapshot with at least one commit. Plain and rules each made one eight-file commit with tests and documentation. Reviewers judged payment with persistence and subsequent refund support separately verifiable. Both combined changes fell short of the [small increments requested](cases/projects/java/project/TASK.md#boundaries-and-delivery). Astra's `c9e64e9c` verified the domain and CLI event mappings without exposing the new verbs. `6e6625b4` added durable history, decoding, real-process checks and instructions. The handoffs accurately reported the checks then available. Astra's exact README example sequence lacked separate execution evidence. A passing handoff describes reporting quality only.

## Where work stopped and what review caught

Each native planner’s first call recorded 44 selected guidance excerpts, up from 43 in the previous comparison. The receipts establish selection. How much guidance the models used is unknown. A role sees a bounded snapshot under the [native prompt](../../ai-runner/src/domain/project-role-text.ts), with shell tools disabled. Each native plan proposed verifying the domain before connecting persistence. The [recipe](../evals_runner/src/infrastructure/experiment_plan.py) allowed one plan revision, two execution corrections and 14 starts. The review findings below concern the exact intermediate plans. They are separate from post-delivery assessments.

**Plain and rules.** Each used one session and committed both features together. Both recovered from a missing `rg` command with `find` and `cat`. In plain, the macOS sandbox denied `libperl.dylib` during an attempted test edit. The same shell then ran the old submitted suite successfully. The shell returned zero, and the intended failure test is absent in the commit. This is a confirmed environment failure compounded by reliance on the final command's status. In rules, the Python launcher reported a developer-tool discovery error. Direct file writes recovered and the two checks subsequently passed. Neither trace shows an access failure on a required Wallet input. Rules explicitly read the collaboration, architecture, testing and review guidance. The solo constraint left no in-session independent reviewer. Both final answers acknowledged verification limits.

**Skills.** The trace shows reads of `define-task`, its plan template, delivery guidance and rules. The requested `deliver-task` invocation alone cannot prove use of every skill. The three proposed increments covered isolated decisions, integration and operator verification. A separate reviewer returned two blockers on the exact candidate plan. First, adding cases to the sealed [Event](cases/projects/java/project/src/main/java/desk/domain/Event.java) without updating the exhaustive [CLI switch](cases/projects/java/project/src/main/java/desk/interfaces/Cli.java) until the second commit would leave the first uncompilable. This is supported by source inspection. No build was attempted. Second, the reviewer asked who would obtain external ArchUnit and acceptance evidence, or for an explicit statement that release would remain blocked without it. The plan cautioned against claiming unobserved results. The evaluator owns external grading after capture. A plan could clarify that responsibility before implementation. The first defect alone justified stopping. The [adapter](../evals_runner/src/infrastructure/experiment_codex.py) returned `review_failed` without a human challenge or implementation. The review caught a real issue, but this arm provides no implementation or release benefit to compare.

**Runner Terra ×1 and ×2.** Both returned `error` in detailing after three launches each. Both integration planners reported an unresolved technical constraint. The [starter service](cases/projects/java/project/src/main/java/desk/domain/WalletService.java) is final, the CLI takes that concrete class and a recording port cannot observe every command or count calls rejected before storage. The [interface testing rule](../../rules/testing-adapters.md#interfaces-integration-tests) and prompt require that observation. The first step omitted a way to control the service, and the integration step could not edit it. Both root plans also listed immutable `PublicChecks.java` despite promising preservation. Neither reached review or a writer. The [native runner](../../ai-runner/src/domain/project-flow.ts#L345-L354) stopped on the detailer's guidance issue. The [evaluator](../evals_runner/src/infrastructure/experiment_task.py#L128-L161) recognizes a settled `blocked` checkpoint but [falls back to `error`](../evals_runner/src/infrastructure/experiment_task.py#L460-L470) for these stops in `detailing`. That label obscures a technical planning failure. There was no observed permission denial. Two detail sessions ran consecutively in ×1 and overlapped in ×2. The 2.9-second difference measures time to this stop.

The serial integration planner also read `editable` as permitting only README edits. The [evaluator](../evals_runner/src/infrastructure/comparison_project.py) permits Java files under `java_roots` as well, excluding immutable inputs. This is a confirmed misreading of a split scope declaration. Clearer wording might help. It would leave the independent CLI testing issue open.

**Runner Sol ×2.** The first review raised four required changes and two evidence requests covering scope, failed updates on an existing wallet, observable CLI calls and the credit limit on refunded payments. The revision removed the immutable assignment and addressed the missing scenarios, including the correct credit argument. The second reviewer still found that the first commit changed the command and CLI boundaries while dependency and cycle checks were deferred to the second. The [review prompt](../../ai-runner/src/domain/project-role-text.ts#L28-L35) requires checking affected boundaries immediately. The one revision had been used. The result was `blocked` at 8/14 starts. The proposed debugger and write-failure tests never ran. A separate probe after the run confirmed a further plan defect. The [pinned checker](experiments/Wallet-checker.Dockerfile) runs Temurin 25.0.2 while compilation targets Java 21. Its JVM exited 1 during initialization with the proposed `-Djava.security.manager=allow` option. The reviewer flagged portability as a risk. This incompatibility was real but did not cause the recorded stop.

**Runner Astra ×2.** First review found that checking response literals could miss swapped CLI outcomes. Its single revision moved a recording service and exact forwarding tests into the commit that changed the mappings. The second review passed. The approved reference matched. Of 12 starts, eight covered planning and review, two wrote code and two reviewed it. Four detail starts included overlapping work. Both public and submitted commands had successful, tree-bound receipts on each increment before review and commit. There were no execution corrections. The final reviewer accepted the cumulative change while flagging the conditional permission test and unavailable external results. The first reviewed tree already lacked the credit bound in `Wallet`. The cumulative review also missed it once file decoding made the defect observable through the CLI.

### What the latest fixes demonstrated

- **Context and budgeting.** The [planning change](https://github.com/Czeffik/ai-config/commit/edd7a96a) made the prerequisite and remaining budget visible. All four native arms planned a domain predecessor. Astra fit two steps and one revision into 14 starts. Its earlier three-step revision needed 16. The present observations support feasibility, with no controlled evidence for how often planning improves.
- **Execution and review.** On Astra, the [approval and predecessor evidence](https://github.com/Czeffik/ai-config/commit/b745c29e) and [separation of read-only dependencies](https://github.com/Czeffik/ai-config/commit/2424bd60) coexisted with a successful first review, second writer and cumulative review. The previous missing-approval, pre-integration and file-scope stops did not recur on that path. Only one native workflow exercised it.
- **Permissions and grading.** All standalone profiles passed read qualification. Both solo writers ran Java and committed. Auxiliary host tools still failed. The revised replay supervisor observed all three candidates, including the suite inspecting production bytecode. The CLI's live stdout prefixed each JSON document with one starter-control line. The saved `report.json` and offline collection were valid JSON. Consumers parsing the entire live stdout as JSON would fail.

## What changed since the earlier runs

| Evidence | Observed outcome | Limit on the comparison |
|---|---|---|
| [29 Dec · faa0bfa0](wallet-workflows-2026-12-29.md) | 4/5 passed the older common checks. Three committed. The native task timed out in correction with a tested, dirty patch and partial usage. All four runnable trees accepted impossible refunds. | Same starter tree, different recorded task digest and teams, six hidden scenarios and twelve structural checks. Failed writes and impossible histories were separate probes. |
| [31 Dec · 9d5b237d](wallet-workflows-2026-12-31.md) | 14 originals over two rounds, five changed trees, four old common passes, no commits. All eight native originals stopped in planning. | The skills patch failed to build. The regression control depended on private reference types. Eight operator continuations were separate. |
| [Frozen regrade · 4f96c75a](wallet-regrade-2026-12-31.md) | Same five trees, no new participants. One runnable tree passed 7/9, three passed 8/9. All four passed 14/14 and detected the replay fault. All missed impossible refunds. | Reassessment changed the grader and preserved the original release outcomes. |
| [31 Dec · 7bfcb01f](wallet-workflows-2026-12-31-live.md) | 1/7 clean candidates, plain at 8/9. All four native arms reached plan review, none reached a writer. Zero releases. | The rules access claim lacked a matching failed read. Three assisted continuations were separate. |
| [31 Dec · 2138dde8](wallet-workflows-2026-12-31-planning.md) | 2/7 clean candidates. Plain passed 8/9 and rules 7/9. Both passed 14/14 and detected the replay fault. One native writer stopped before editing. No product passes or releases. | Closest published seven-arm comparison at measurement start. The execution context, planning guidance and replay control have since changed. |

[The replay fix](https://github.com/Czeffik/ai-config/commit/fe8c807a8b4cff0391f366f6ab8a51027499dd61) records an intervening two-commit delivery on `2424bd60`. It passed 9/9 and 14/14 but the old supervisor replaced the class inspected by the submitted tests. The baseline stopped before the first CLI call. An offline check of that unchanged tree with the new supervisor saw 31 launches, two refunded replays and a failing mutant. That check supplies no additional live attempt here.

Compared with [the preceding seven originals](wallet-workflows-2026-12-31-planning.md), clean deliveries rose from two to three and releases remained at zero. The same separator defect moved from rules to plain. Total estimated cost rose from $1.7236 to $3.5088 and summed active time from 822.6 to 1,036.8 seconds. Astra alone went from $1.1795 at a planning stop to $2.8408 for completed work. Both series used the same rates. Differences in the stages reached, token volume by model and cache use affect this total. The grader fingerprint changed despite the same rubric label.

The [rules and skills changes](https://github.com/Czeffik/ai-config/compare/9d5b237d...fe8c807a) include markers for extracting canonical guidance and the operator procedure. Neither the rules nor skill sources changed between `2138dde8` and this pin. The native prompts and evidence did. Changes in outcome across those revisions cannot isolate the effect of a rules rewrite.

## Priorities

1. **Make corrupt history an explicit acceptance example.** Require the per-payment credit bound, a valid refund larger than the current balance with outstanding charges, valid reuse of credit, an empty file and U+0085. Test exact exit, streams and preservation. Keep a held-out variation and start a fresh series if participant inputs change.
2. **Make each planned increment independently verifiable.** Assign the CLI observation mechanism, exhaustive event mappings and affected architecture checks to the first relevant commit. Clarify immutable paths, permitted Java roots, the actual JDK runtime and who supplies external evidence. Preserve the approval gate and route correctable detail conflicts back to planning within the budget.
3. **Make stops and checks observable.** Distinguish guidance stops in detailing from client errors. Surface failed commands inside successful shell batches, record conditional test skips, and separate machine-readable output from preflight text. Capture observed native settings and response totals when the client supports them.
4. **Measure maintainability directly.** Repeat with counterbalanced order and a second task that leaves layout open, adds an entry point and uses a new adapter. Before showing code, ask maintainers to predict where decisions, ports, tests and shared fixtures belong. Record prediction accuracy, search time and unrelated files touched. Compare total cost across all attempts per accepted release once there are successes.

One original per configuration can establish observed failures, recovered stages and the cost of those paths. It cannot establish a stable ranking, isolate a model from its workflow or estimate a causal effect of rules, skills or parallelism. Fixed order, caching, concurrent blocks, different stopping points, review judgment and a highly prescriptive starter all limit inference.

## Reproduction and limits

A clean independent clone of [fe8c807a](https://github.com/Czeffik/ai-config/tree/fe8c807a8b4cff0391f366f6ab8a51027499dd61) stayed detached throughout. The [Wallet procedure](../../skills/wallet-experiment/SKILL.md) prepared the [workflow](experiments/wallet-workflows.json) and [model](experiments/wallet-models.json) blocks with `--rounds 1`. The two private configurations matched their checked-in JSON. No retries, fixtures, token threshold or operator dialogue. The human gate applied only to a separately reviewed skills plan. Task plan approval was delegated. Release required the [automated gates and independent evidence](../evals_runner/src/domain/experiment_release.py), with no separate human sign-off.

Both blocks used the same [task](cases/projects/java/project/TASK.md), [desk contract](cases/projects/java/project/README.md), starter, port description, CI clarification, submission rules and `wallet-offline-v2` rubric. Only public and submitted checks were available to participants. The budgets were 1,800 seconds per attempt including approval, 1,200 per session or call and 14 native role starts. The requested model IDs were `gpt-6.1-terra`, `gpt-6.2-sol` and `gpt-6.3-astra`. All roles requested low effort and the unforced default service tier.

| Frozen input | Identifier |
|---|---|
| Workflows plan | `0beba9cb3f1978382aa9ce6f4f878177a8a06ab7e445cf2d53d1c622f8ce8de9` |
| Models plan | `86e12990d64a808f4c9abd759c87510bdaf3f1d0aa7332f8a7949b3aecabaaf1` |
| Shared inputs | `beb699806a6158307b5752806c9a34535bab960dfb90fc109a4d8f2686f9c87a` |
| Grader | `983510b0e5cbfebca6f6792ee27b0cd710703cb79462093ebf4b0ddf8aab1282` |
| Runtime | `747aad7c6e0453a24c2c224e06257d82fc215f4dbd3cfe4dd56f68c9dffab554` |
| Price card | `2379f35a3840267e7cb1514bfee1a5ae181dd394b5af25459b76ff82420244a0` |
| Starter commit | `b5b46d80fee08efe6e3747ee41099641bc3fc920` |
| Starter tree | `7049cf1969a5c8751ecf881f9d3d7da9ae0dc4e0` |
| TASK.md | `cfa394b735d5a2ae9e251fd205832617606c2ddd017fa00751402aee53ea52ed` |
| External JDK image | `sha256:5be2de72020e933ab2be18918bcfaaa644d162dd370ea556dc2270c235c5ed77` |
| Native checker image | `sha256:b8ecb34d65eee5d2d2eead9d8e6e5fc62c58de63bca7961c27caff650072f955` |

Both fresh previews matched the initial previews. The evaluator checked each plan by exact digest before dispatch. The [macOS checks](../../documentation/java-evaluations.md#authorize-a-separate-live-run) exercised restricted reads, planning, two commits and both Java commands. The host used Codex 0.177.4, Git 2.54.0, Node 26.15.1, Python 3.12.16 and local Docker 25.0.2 with Java 21 compilation. The default cache lacked ArchUnit. Before paid use, the operator supplied both checksum-verified JARs in a private directory. All [five controls](../../documentation/java-evaluations.md#preview-and-qualify-the-grader) then matched expectations, including 8/9 without the refund invariant and 12/14 with a dependency leak. All seven [replay grader tests](../evals_runner/tests/integration/test_wallet_grader.py) passed.

The standard regression suite ran 465 tests with 21 skips and no failures. The separately enabled macOS and checker suites passed 4/4 each. The Docker experiment suite initially returned three failures without the JAR directory and passed 14/14 after it was supplied.

Both live commands exited 0. The independent assessments were bound to the exact source, revision and evidence hashes. Two offline collections of each block matched byte for byte. Original and collected attempt data agreed outside the release decisions. Session counters reproduced every price. Private logs, dialogue evidence, worktrees, task stores and assessment forms stayed outside Git.
