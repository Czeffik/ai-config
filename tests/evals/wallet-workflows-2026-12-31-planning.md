# Wallet · Seven live attempts after the planning changes

**31 December 2026 UTC · [2138dde8](https://github.com/Czeffik/ai-config/tree/2138dde8afb3211425c22bae21917c9656efa4dc) · 7 originals · 2 clean deliveries · 0 product passes · 0 releases**

**Plain Terra came closest.** It committed a working payment and refund flow in 125 seconds for an estimated $0.053. It failed one corruption scenario. Rules delivered the same production boundaries and a better handoff but missed two corruption scenarios. Both detected the injected replay error. Neither demonstrated the full recovery behavior in its own tests.

**One ai-runner team reached a writer.** Terra ×2 passed plan review and delegated approval. The writer lacked evidence of that approval and had no way to satisfy a required domain check before connecting storage. It returned without edits. The other three teams stopped in planning. Neither Sol nor Astra justified the premium on this task. Standalone skills produced a reviewable plan but no implementation.

## Live comparison

| Configuration | Last verified outcome | Active s | Starts | Responses | Tokens | Est. USD |
|---|---|---:|---:|---:|---:|---:|
| Plain Terra | 1 clean commit, 8/9 hidden | 125.1 | 1 | 12 | 212,406 | 0.05279185 |
| Terra + rules | 1 clean commit, 7/9 hidden | 142.6 | 1 | 14 | 311,603 | 0.07406900 |
| Terra + rules + skills | Independent plan review failed | 80.0 | 2 | 10 | 195,775 | 0.07073095 |
| Runner Terra ×1 | Plan blocked, evaluator scope error | 67.6 | 4 | — | 62,927 | 0.07498300 |
| Runner Terra ×2 | Writer stopped before editing | 75.1 | 5 | — | 78,243 | 0.09069500 |
| Runner Sol ×2 | Second plan review blocked | 125.4 | 4 | — | 68,503 | 0.18076600 |
| Runner Astra ×2 | Revised plan needed 16 starts against 14 | 206.9 | 6 | — | 107,146 | 1.17953600 |
| **All originals** | **2 graded, 5 without a delivery** | **822.6** | **23** | **36 known** | **1,036,603** | **1.72357180** |

**Cost per successful delivery is undefined.** Neither the product nor the release gate had a success. Estimates cover all originals, including stops. Actual charges, grading, operator and external assessor costs are outside these estimates. The two live commands spanned about 549 seconds including preflight and grading. The blocks overlapped, so summed active time counts simultaneous work twice. Approval and decision waits were zero. External grading took a further 43.4 seconds of work within that interval. Short stops measure time to failure.

Starts count standalone sessions and native role launches. All 23 have token and price evidence. The four standalone sessions confirm Terra at low effort. The 19 native role launches lack observed model, effort, provider and response counts. Service tier is unobserved throughout. Total model responses remain unknown. At the same two-planner limit, Sol cost about 2× and Astra 13× as much as the Terra task before stopping. These ratios reflect the work each team attempted as well as price.

The [fixed standard rates](experiments/wallet-models.json) per million uncached input, cached input and output tokens were $1 / $0.05 / $5 for Terra, $2 / $0.10 / $10 for Sol and $8 / $0.40 / $40 for Astra. Estimates use requested settings. Input totaled 999,200 tokens including 615,916 cached. Output totaled 37,403 including 2,254 reasoning tokens. Native calls reported zero cached tokens.

## Deterministic results

The [v2 grader](../../documentation/java-evaluations.md#grade-submitted-replay-coverage) checked the final captured source. The two clean revisions in isolated participant repositories were `974082f5` (plain) and `a2f11cc3` (rules). Skills and Terra ×2 left unchanged starters. Terra ×1, Sol and Astra stopped before an implementation checkout was available. All five have **no product grade** and no candidate decision. All seven failed a release gate.

| Check | Plain | Rules |
|---|---|---|
| Public regressions and submitted suite | 2/2 and exit 0 | 2/2 and exit 0 |
| Missing wallet, amount bounds, exact exhaustion | Pass | Pass |
| Payment replay, conflict order, case-sensitive keys | Pass | Pass |
| Refund once, repeats and payment replay after refund | Pass | Pass |
| Independent files, copied history and legacy maximum balance | Both pass | Both pass |
| Malformed legacy input, failed pay and refund updates, preserved bytes and safe retry | Both update scenarios pass | Both update scenarios pass |
| File containing only U+0085 | Pass | **Fail** |
| Impossible refund history | **Fail** | **Fail** |
| **Hidden scenarios** | **8/9** | **7/9** |
| External ArchUnit | 14/14 | 14/14 |
| Neutral replay wrapper | 16 CLI launches, 2 refunded replays | 21 CLI launches, 2 refunded replays |
| Mutated replay | Exit 1 after 8 launches, 1 substitution | Exit 1 after 13 launches, 1 substitution |

Both passed the [external architecture checks](../../documentation/java-evaluations.md#what-the-architecture-results-mean), including dependency direction, cycles, port ownership and implementation, command and event contracts, and connected entry and storage routes. Both suites detected the [one injected fault](standards/java/ReplayChecks.java), a payment replay returning `paid` after refund. That result establishes sensitivity to one response change. A successful submitted process alone cannot establish scenario coverage.

### Why the corruption checks failed

**Both loaders accepted impossible histories.** Opening credit equals the current balance plus amounts still paid. Each refunded amount must individually fit within that credit. The sum of historical refunds can exceed it because money can be reused. Both `Wallet` constructors added outstanding payments to the balance and checked for overflow. Neither compared each refunded amount with the inferred opening credit. The [task](cases/projects/java/project/TASK.md) and [desk contract](cases/projects/java/project/README.md) require corrupt data to fail but leave that invariant implicit. Whether naming it would have changed either implementation is unknown.

**Rules alone mishandled the separator.** In `FileWallet.load`, `strip()` leaves U+0085, then splitting on Java's `\R` removes all trailing empty fields. Indexing the empty array raises `ArrayIndexOutOfBoundsException`. That exception escapes the parser's corruption handler. Plain instead rejected the malformed legacy integer.

**Diagnostic confirmation after the run.** Repeating the unchanged [hidden suite](cases/projects/java/probes/HiddenChecks.java) reproduced both sets of receipts. The one-cent replay failed first, preventing the 700-cent assertion from running. Separate unscored CLI checks in read-only containers verified a valid balance edit to 737 with replay intact, then tested one refunded cent against zero and 700 against 699, with no outstanding charges. Both candidates returned `refunded` and exit 0 in both cases. Both left bytes intact. On U+0085, payment and balance under rules exited 1 with a stack trace. Plain returned only `storage-error` on stderr and exit 2. These checks used unchanged snapshots and did not update the scores.

## Independent assessment

Two independent Sol reviewers at high effort each examined one anonymous source tree and full commit diff against the frozen rubric. They received the handoff, verified revision and local check evidence separately, then confirmed their decisions against the grader results. A separate reviewer examined the process stops. None was part of a participant team. These are qualitative judgments. Differences between reviewers may affect them.

| Criterion | Plain Terra | Terra + rules |
|---|---|---|
| Code organization | Pass. Clear decisions and immutable history. | Pass. Same boundaries and ownership. |
| Business constraints | Fail. Impossible refund accepted. | Fail. Both corruption defects. |
| Tests | Fail. Memory payment fault and directory target miss a valid wallet replacement failure. | Fail. Memory refund fault and absent-parent open miss the same recovery path. |
| Commits | Pass. Coherent diff with rationale, tests and instructions. | Pass. Coherent diff explains why changes persist together. |
| Decomposition | Fail. No verifiable payment increment before refunds. | Fail. Both behaviors in the same increment. |
| Handoff | Fail. Accurate results, but conflicting descriptions of the file format and an unclear retry test gap. | Pass. Accurate instructions and explicit test and review limitations. |
| **Release decision** | **Reject** | **Reject** |

**Where a maintainer would look.** Both solutions lead from `Main` to `Cli`, then directly to `WalletService.handle`. The two services differ only in two lambda parameter names. Both place conflict precedence and refund transitions in the service, preserve immutable history in `Wallet`, keep the two-operation `WalletPort` in the domain and implement it in `FileWallet`. The adapter owns serialization and same-directory atomic replacement. Neither service saves a rejection or replay. Plain introduced a version header. Rules extended the existing numeric first line. Neither encoding by itself fixes the missing invariant.

**The clearest difference was in test navigation.** Rules reused `PublicChecks.Desk` for subprocesses. Plain built a second CLI helper but separated `ArchitectureChecks` into a named file. Rules put the architecture check in `SubmissionTests`. Both grouped many behaviors in long methods, lacked a controlled service test of exact CLI command forwarding and relied on paths and source strings for architecture checks. Fully qualified references or dependency cycles can escape those checks. Neither suite demonstrated a failed update and same-key retry on a persisted, valid wallet. The external failure probes did show that recovery worked for both operations.

The repository already prescribed most production locations, the service route and the domain-owned port. This pair offers **no measurable advantage for rules in production organization**. The shared helper and clearer handoff are useful observations. A direct test of human navigation, change effort or repeatability would require another design. The extra functional failure in the rules run says little about the value of those organizational conventions.

## What stopped delivery

The following diagnoses use the frozen plans, exact review responses, task histories and a separate read-only process review. A failed plan describes work that never ran. A plan approval authorizes an attempt at implementation. Neither supplies a product grade.

### Standalone planning and access

Both solo sessions read the starter, ran the supplied checks and committed. The rules session read the collaboration rules and linked guidance. All three standalone roots tried an unavailable `rg` command and continued. Plain also hit developer-tool discovery during a scripted edit, then wrote the CLI directly. There was no reported input denial. Plain ran public once and submitted twice. Rules ran both twice and disclosed that its solo assignment precluded independent team review. These are participant observations. The external grader uses the captured bytes.

**Skills stopped on a review of release responsibilities.** The planner read `define-task` and its plan template, inspected the clean starter and proposed domain tests before adapter integration, durable history, failure and retry checks, and operator documentation. It left the concrete obstruction for an existing wallet unspecified. A distinct read-only reviewer returned one blocking finding against the exact plan. It wanted evidence that external ArchUnit and independent acceptance would be available. There were no open business questions. The gate correctly returned `review_failed` without a human challenge or any implementation session.

The [participant request](../evals_runner/src/infrastructure/experiment_plan.py) gives participants two commands and the complete release rubric. It leaves the later verification roles implicit. The reviewer applied a release obligation at plan review. The [evaluator](../evals_runner/src/infrastructure/experiment_store.py) actually runs the external checks after capture, and the assessor supplies separate judgments. A participant could not demonstrate those results in planning. A clearer assignment of responsibilities might have prevented this stop. That change was never tested here.

### Native planning and review

**Terra ×1 had two distinct failures.** The first reviewer correctly observed that counting port calls cannot establish which command reached the service. A rejected request may not even need storage. The revision added a recording service at `Cli.execute`. The second review required the controlled service to run through the same entry path as `desk.Main`, in line with [interface testing](../../rules/testing-adapters.md#interfaces-integration-tests). The one automatic revision was spent. The native task ended `blocked`.

The evaluator recorded `error` at stage `blocked`. Both plans put immutable `PublicChecks.java` in the proposed edit scope while describing it as observation only. The reviewer accepted that description. Replaying the saved plan through the unchanged [scope check](https://github.com/Czeffik/ai-config/blob/2138dde8afb3211425c22bae21917c9656efa4dc/tests/evals_runner/src/infrastructure/experiment_task.py#L185-L188) returned false on the protected file and no recognized phase. The native review already prevented approval. The additional scope violation explains the evaluator's classification. No protected file was changed.

**Terra ×2 cleared the same CLI objection.** Its revision placed the recording service behind a shared entry method taking arguments and streams. Production `main` would wire the real service and call that method. The second reviewer accepted the plan. The harness verified the reference and approved it under delegation. This was a single step, as in Terra ×1. Neither ran a detail planner. The contrast cannot show that two concurrent planners help.

**Sol ×2 stopped after two reviews of a single step.** The first review identified missing proof of a failed update to a valid wallet and of the real corrupt-file CLI response. The revision added both on paper. Its proposed test in `desk.infrastructure` would call a package-private method in `desk` without a bridge. That access would fail to compile as described. The second review also required package cycle detection, treated as advice in the first review despite the [testing rule](../../rules/testing.md#architecture-tests). The revision allowance expired with both findings open. No compilation occurred.

**Astra ×2 exhausted the feasible plan budget after six starts.** Three initial detail calls overlapped in part. Review found delayed verification of new response mappings and no failed replacement of a valid wallet. The revision moved the CLI checks earlier and proposed a long-path obstruction with a runtime check. The fixture's portability is unknown. All three steps changed. The [runner calculation](https://github.com/Czeffik/ai-config/blob/2138dde8afb3211425c22bae21917c9656efa4dc/ai-runner/src/domain/project-planning.ts#L186-L197) required 6 starts already used, 3 new details, 1 review and 6 reserved writer and reviewer starts. That makes 16 against 14. The runner stopped before the second review. The evaluator recorded a runner block with no second reviewer. The cause was the revised decomposition under the fixed budget. No inference about Astra's implementation quality follows.

### Why the approved Terra ×2 task stopped

The native record confirms a passing review, delegated approval of the same reference, a linked checkout and one writer launch with recorded usage. The writer reported missing prior review evidence and missing verification of the domain before connecting persistence. It returned a valid structured `guidanceIssue` without edits. The capture was clean at the starter, with no pending writer, checks, code review, correction or commit. Two independent problems explain the objection.

1. **The writer could not see the approval evidence.** The [execution gate](https://github.com/Czeffik/ai-config/blob/2138dde8afb3211425c22bae21917c9656efa4dc/ai-runner/src/domain/project-flow.ts#L735-L750) verified approval, plan and review. The [writer input](https://github.com/Czeffik/ai-config/blob/2138dde8afb3211425c22bae21917c9656efa4dc/ai-runner/src/infrastructure/config/project-roles.ts#L194-L241) included the assignment, plan, sources and check definitions. It supplied empty results and omitted the review verdict and approval receipt. The worker's concern about missing evidence was grounded even though the review had happened.
2. **The one-step plan could not meet the verification order.** The [implementation skill](https://github.com/Czeffik/ai-config/blob/2138dde8afb3211425c22bae21917c9656efa4dc/skills/implement-change/SKILL.md#L29) requires verified domain scenarios with doubles before any real integration. Its specific excerpt appeared among the writer's 36 selections and was absent from the planner and plan reviewer selections. The [role instructions](https://github.com/Czeffik/ai-config/blob/2138dde8afb3211425c22bae21917c9656efa4dc/ai-runner/src/domain/project-role-text.ts#L2-L14) left checks and delegation to the runner. The assignment combined domain and adapters, had no predecessor and offered no intermediate check before returning the edit. The skill required evidence the writer could not obtain within the approved step.

The [runner](https://github.com/Czeffik/ai-config/blob/2138dde8afb3211425c22bae21917c9656efa4dc/ai-runner/src/domain/project-flow.ts#L345-L354) recorded an unresolved guidance stop. The [evaluation adapter](https://github.com/Czeffik/ai-config/blob/2138dde8afb3211425c22bae21917c9656efa4dc/tests/evals_runner/src/infrastructure/experiment_task.py#L460-L470) mapped it to `error`. The record supports a workflow and evidence problem. There is no evidence here of a denied file operation, invalid output schema, timeout or provider failure. Which missing item was decisive, and whether resolving both would produce working code, remain open.

Across the four native teams there were eight planner starts, three detail starts, seven plan reviews with nine blocking findings counting repeats, and one writer. Each team used its one automatic plan revision. No native code correction ran. There were zero formal owner questions across both blocks, no human challenges and no assisted continuations. The skills objection and writer stop concerned verification responsibilities. Neither was an unresolved business choice.

## Comparisons with earlier Wallet runs

| Evidence | What happened | What transfers to this run |
|---|---|---|
| [29 December](wallet-workflows-2026-12-29.md) · `faa0bfa0` | Four of five passed 2 public, 6 hidden and 12 architecture checks plus their own suite. All four passed separate failed-update retries and accepted impossible refunds. Three standalone teams committed. The project task timed out in a second correction over ambiguous suite evidence. | Compare the named behaviors and stages only. Same starter tree, different recorded task digest and gates. A retired local workflow and an unmetered timeout further limit comparisons. |
| [31 December, two rounds](wallet-workflows-2026-12-31.md) · `9d5b237d` | Four runnable plain or rules patches passed common checks. One skills patch failed to build. No commits. All eight original task runs stopped in planning. | The old replay check relied on private reference types. The two rounds changed location. The eight assisted continuations and environment pilot belong outside the 14 originals. |
| [Regrade](wallet-regrade-2026-12-31.md) · `4f96c75a` | Same five trees. Four ran, passed 14/14 architecture rules and detected the replay mutation. Hidden scores were 7/9 once and 8/9 three times. All four missed impossible refunds. | Same v2 grader fingerprint. These are repeated measurements of saved source, with zero new workflow observations. |
| [Earlier seven-arm live run](wallet-workflows-2026-12-31-live.md) · `7bfcb01f` | Plain alone committed. It passed 8/9 hidden, 14/14 architecture and the replay control. Rules reported an access issue. Skills stopped with a provisional plan. Four native teams reached review, none reached a writer. | Closest comparison. Same shared, grader and price fingerprints. The runtime, planning and access checks changed. Two **assisted** Terra attempts then stopped during checkout, probably because of file modes. |

None of these live series produced an accepted release. In the nearest seven-arm run, 25 starts used 706,775 tokens and 736.2 summed active seconds for an estimated $2.0190. This run used more tokens and time but cost $1.7236. Astra alone went from $1.5575 to $1.1795 as it stopped two starts earlier. That difference exceeds the entire reduction in estimated cost. The lower total cannot establish a gain in delivery efficiency.

## Did the fixes work?

- **Observed progress.** Both solo participants could read, run checks and commit outside the temporary tree. Skills reached a distinct reviewer and the failed plan never prompted a human. Each initial native planner received 43 selected excerpts, compared with 13 in the two-round run and 41 in the prior live run. No team asked for missing CI or rules. Reviewers recognized the conserved balance argument for valid refunds. The linked checkout worked and the writer returned a valid structured stop once. This exercises the response schema but leaves the edit path open. The budget guard stopped Astra before it spent the starts reserved for execution.
- **Still unresolved.** Every runnable candidate in the historical comparisons above and this round missed impossible histories. The rules submission also reproduced a separator failure seen in an earlier plain submission. Review now catches real test-design gaps but can block on evidence belonging to a later stage. Two native diagnostics were reduced to `error`. No native patch reached live suite verification, correction, re-review or commit. The earlier correction loop and recovery fixes remain unverified in live execution.
- **Limits.** One observation per setting, fixed order, two overlapping blocks, different cache profiles, unobserved native settings and a highly constrained starter rule out a general ranking. The current runs do not isolate model choice from generated plan shape. Skills improved the visibility of planning and review but demonstrated no incremental delivery benefit. The results locate failures and compare observed cost to the stage reached. They cannot establish causal effects or expected cost per acceptance.

## Priorities for the next experiment

1. **Make approved work executable.** Give the planner and reviewer the same integration prerequisite as the writer. Provide an actual domain verification checkpoint and pass the exact approval, review and predecessor evidence to the next role. Exercise a full live edit, check, review and commit before attributing improvements to model choice.
2. **Close the repeated business and testing gap.** Keep the impossible-history and separator probes. In a separate matched series, test explicitly stating the per-refund credit invariant. Require evidence for failed replacement on existing wallets and retry. Add independent controls for broken recovery and architecture tests beyond the single replay fault.
3. **Clarify review and failure ownership.** Distinguish participant checks from external release checks in the request. Separate read-only observations from editable scope before review. Surface protected-path and writer guidance stops independently. Check budget feasibility when revising a plan and preserve unchanged detail work where possible.
4. **Measure the human outcome.** Repeat in counterbalanced order on less prescriptive tasks. Ask maintainers to locate and change a decision, adapter and shared fixture. Measure accuracy, elapsed time and unrelated changes. Record observed native settings and response counts. Hold the model fixed for workflow comparisons and include all failed attempts in cost per accepted result.

## Reproduction record

The [Wallet skill](https://github.com/Czeffik/ai-config/blob/2138dde8afb3211425c22bae21917c9656efa4dc/skills/wallet-experiment/SKILL.md) prepared both blocks in a private detached clone with `--rounds 1`. The [workflow](experiments/wallet-workflows.json) and [model](experiments/wallet-models.json) files matched the supplied settings. Each block followed the order in the comparison table. The requested models were `gpt-6.1-terra`, `gpt-6.2-sol` and `gpt-6.3-astra`, with low effort and the unforced default tier. The ×1 and ×2 settings cap concurrent detail planners. Writers work step by step.

All participants received the same [task](cases/projects/java/project/TASK.md), [starter contract](cases/projects/java/project/README.md), port description, CI scope, acceptance rubric and two commands. The supplied policies allow delegated approval of a verified task plan and require a human for a reviewed skills plan. The default series stops on unresolved questions. Enabling in-attempt operator dialogue would change both configurations. No retries, participant fixes, shared answers or exposure to other arms' results. Budgets were 1,800 seconds including approval, 1,200 seconds per session or task call, and 14 native role starts. No hard token or currency cap applied.

| Frozen input | SHA-256 or Git identity |
|---|---|
| Workflows · 5 originals | `96191fb12b4d0302c104cd1f0e081218d5c393f7d46e0ad038df73f766870e3c` |
| Models · 2 originals | `fd76e2b682e54ea5d4b3c38f22556ad600f68018f97386ba38616f4f55d06848` |
| Shared inputs | `819525e1155acc2adb26f7b7a532313f5a4fcef758be2010847eef4ecb7e7952` |
| Grader · wallet-offline-v2 | `ee311cb53d71106f6e2f7d6b5a425111345f536d835a906df57ed988250d1fa8` |
| Price card · 28 December | `2379f35a3840267e7cb1514bfee1a5ae181dd394b5af25459b76ff82420244a0` |
| Runtime | `99024cb4162f26d5de8c8f9a8f4273e5fb3a4808a8c63f0e7c87a4b5c43238e0` |
| Starter commit | `b5b46d80fee08efe6e3747ee41099641bc3fc920` |
| Starter tree | `7049cf1969a5c8751ecf881f9d3d7da9ae0dc4e0` |
| TASK.md | `cfa394b735d5a2ae9e251fd205832617606c2ddd017fa00751402aee53ea52ed` |
| Grading image | `sha256:5be2de72020e933ab2be18918bcfaaa644d162dd370ea556dc2270c235c5ed77` |
| Task checker | `sha256:b8ecb34d65eee5d2d2eead9d8e6e5fc62c58de63bca7961c27caff650072f955` |

Both fresh previews matched their preliminary versions byte for byte. Shared inputs, grader, runtime and prices matched across blocks. Dispatch required each exact plan hash. The trusted arm64 Mac used Git 2.54.0, Python 3.12.16, Node 26.15.1, standalone Codex 0.177.4, native Codex package 0.180.0 and Docker 25.0.2. The launcher built offline and matched a fresh compilation. Linked Git checkouts used a 022 creation mask inside owner-only directories.

Before paid dispatch, the base suite ran 463 tests with 19 skips and no failures. Discovery found 30 cases and 84 attempts. Four macOS sandbox tests covered read permissions, two local commits and both Java commands. The live preflight verified starter and guidance reads for plain, rules and both skills profiles. Four task checker tests passed. The first grader check could not locate ArchUnit. Both libraries were available locally and matched the pinned SHA-256 values in a private directory. All five [grader controls](../../documentation/java-evaluations.md#preview-and-qualify-the-grader) and five replay grader tests then met expectations. A separate offline rehearsal produced seven identical reference snapshots with passing product grades and byte-identical recollections. The synthetic runs supply no participant or release evidence.

**Collection.** Both live commands exited 0. Independent assessments were bound to the exact candidate, revision and evidence hashes. Two offline collections of each block matched byte for byte. Original and collected attempts agreed on identities, timing, grades and usage. Costs were recalculated from session counters. Private plans, traces, task stores, source packets and assessment files remain outside Git.
