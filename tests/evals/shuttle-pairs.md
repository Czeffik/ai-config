# Shuttle delivery comparison

**27 December 2026 · Offline qualification only · 0 of 12 deliveries measured**

The two releases reached planning in all twelve isolated rehearsals. No participant session started. We have no measured savings, speedup, cheapest passing team or evidence that smaller models can deliver the same code. The [existing report](README.md) contains no earlier full Shuttle delivery. The earlier tests below help budget the comparison and show which quality checks matter.

- **Prior evidence.** Rules and a skill passed 254 of 288 matched decisions, compared with 222 for the bare project. None of the four Java submissions passed full acceptance.
- **Cost exposure.** Repricing prior workloads gives USD 21.49–34.83 for twelve deliveries with similar cache reuse. The authorized USD 72 ceiling could stop the batch early.
- **Decision.** Keep spending paused until the controlled host, trusted integrations and verifiable billing limits are available. Start with the counted P1 pair. No additional repetition is justified yet.

[Machine-readable rehearsal](shuttle-pairs.json) · [Frozen order and object IDs](shuttle-matrix.json) · [Reproduction and evidence](https://github.com/Czeffik/ai-config/blob/62879a9183ecc788880942247cc844cd8dae0439/documentation/evaluations.md#compare-the-two-shuttle-releases)

## What the previous evaluations establish

The [13 December snapshot](latest.json) at input revision `3ec034a48e9e7d4160bb1b858e1f05a1c10244b4` contains 1,008 decisions and four Java submissions. It is common to both releases. Counting it twice would create a false release comparison.

### Decisions with and without instructions

On the same 24 skill cases across 12 settings, adding the skill to rules yielded 29 more passes. The six rule-only cases have no skill condition and are excluded here. A pass requires at least 80 points and every critical check.

| Condition | Passed | Mean / 100 | Participant seconds | Total tokens | Priced | Estimated USD on priced rows |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Project only | 222/288 | 89.46 | 4,424.18 | 9,988,120 | 288 | 6.7642 |
| Rules | 225/288 | 90.89 | 5,601.52 | 16,223,654 | 272 | 11.6222 |
| Rules and skill | 254/288 | 95.09 | 4,995.68 | 13,887,760 | 287 | 11.7253 |

Across **all 30 cases**, 813/1,008 decisions passed. The original matrix took 4,647 s including pauses, with 17,345.90 summed participant seconds. Only 990 observations had a price under the original protocol, totaling USD 34.31015066. Sol exceeded the historical short-input limit 18 times. Keep the missing prices unknown. The archived [per-task results](skills.md) preserve time and total tokens in the linked JSON. The input and output split survives at setting and policy level. Cached input is included in input.

| Model | Effort | Passed | Seconds | Input | Cached | Output | Priced | Estimated USD |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Luna | low | 24/84 | 957.82 | 2832980 | 2077312 | 24901 | 84/84 | 0.1088 |
| Luna | medium | 54/84 | 1467.58 | 2784395 | 2245888 | 53847 | 84/84 | 0.1032 |
| Luna | high | 60/84 | 2696.34 | 3173428 | 2238336 | 119236 | 84/84 | 0.1755 |
| Terra | low | 72/84 | 1048.73 | 3138833 | 2656000 | 27691 | 84/84 | 0.7541 |
| Terra | medium | 72/84 | 1195.20 | 3555992 | 2972288 | 34901 | 84/84 | 0.9068 |
| Terra | high | 70/84 | 1355.96 | 3669197 | 3049728 | 42273 | 84/84 | 0.9833 |
| Sol | low | 75/84 | 1184.25 | 4445537 | 3129984 | 26865 | 81/84 | 2.9756 |
| Sol | medium | 78/84 | 1437.10 | 5147321 | 3909376 | 38160 | 78/84 | 2.8002 |
| Sol | high | 78/84 | 1736.30 | 5489300 | 4104832 | 50835 | 75/84 | 3.0144 |
| Astra | low | 76/84 | 1285.44 | 3426364 | 2691328 | 23189 | 84/84 | 7.8844 |
| Astra | medium | 76/84 | 1371.91 | 3762017 | 3241856 | 25761 | 84/84 | 6.4885 |
| Astra | high | 78/84 | 1609.27 | 4236776 | 3577216 | 35200 | 84/84 | 8.1154 |

On the 24 skill-enabled decisions alone, Terra low passed 23 and Astra high passed 24. This makes Terra worth testing in delivery. It says little about maintaining working software over multiple commits.

**Earlier comparable edition.** For the 336 matched Plain decisions, passes fell from 268 to 267 and the mean score fell by 0.51 points. Across the 335 priced pairs, estimated USD fell from 8.51683708 to 7.44283020. These are historical snapshot deltas for unchanged prompts. Changed Rules and skill inputs prevent a like-for-like trend. See the [original comparison](https://github.com/Czeffik/ai-config/blob/c67428f2065ee7e0b68213e3adec24e1abafbb84/tests/evals/evaluation-2026-12-13-180922Z-950e51a9.md#reproducibility-against-previous-reports) and [historical coverage](../../documentation/evaluations.md#historical-measurements).

### Code quality and completion

All four Java Wallet submissions passed automation and all four failed independent acceptance. The [original assessment](https://github.com/Czeffik/ai-config/blob/c67428f2065ee7e0b68213e3adec24e1abafbb84/tests/evals/java-wallet-2026-12-13-182245Z-76583cf4.md) found gaps in tests and handoff throughout. Both solo products passed code and constraints. Both delegated products missed a corrupt-history defect. Astra coordinated every team at medium effort. C and D used Luna implementers. Delegation, instructions and review changed together.

| Java condition | Seconds | Input | Cached | Output | Estimated USD | Accepted |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| A · Project only | 196.71 | 312990 | 291584 | 6585 | 0.5513 | No |
| B · Rules | 277.86 | 752104 | 731520 | 8998 | 0.8172 | No |
| C · Skill and Terra review | 692.80 | 4465787 | 4261888 | 30800 | 1.7345 | No |
| D · Skill and Sol review | 761.79 | 5300313 | 5053056 | 35593 | 2.2487 | No |

Coordination consumed 89.9% of the delegated estimate. A deterministic supervisor could avoid some of it. Planning, independent reviews, checks and corrections may offset that saving. Neither arm in the new matrix is a bare-project control. A causal code comparison against bare Shuttle would need separate authorization and matching solo submissions.

## Rehearsal and budget

Before uses [86a64f0](https://github.com/Czeffik/ai-config/tree/86a64f09254a415a2f90b835dcef5b4f2af6acbe), Python, its own procedures and one Docker volume per run. After uses [42d9b33](https://github.com/Czeffik/ai-config/tree/42d9b338d64552a47e46269a027bade888be1b9d), its own procedures, the TypeScript launcher built with Node 26.15.1 and separate SQLite stores. Each line is a **configuration check**. Both model resolvers returned the requested assignments. Actual participant settings, quality, completion, timings, tokens, fixes, human actions and charges remain unknown.

| Order | Pair | Release | Plan author | Other model roles | Store checked | Scenario USD per run |
| ---: | --- | --- | --- | --- | --- | ---: |
| 1 | P1 | Before | Terra low | Terra low | Docker | 0.72–1.09 |
| 2 | P1 | After | Terra low | Terra low | SQLite | 0.72–1.09 |
| 3 | P4 | After | Astra high | Terra low | SQLite | 1.05–2.07 |
| 4 | P4 | Before | Astra high | Terra low | Docker | 1.05–2.07 |
| 5 | P5 | Before | Astra high | Sol high | Docker | 1.72–3.02 |
| 6 | P5 | After | Astra high | Sol high | SQLite | 1.72–3.02 |
| 7 | P2 | After | Sol high | Terra low | SQLite | 0.76–1.23 |
| 8 | P2 | Before | Sol high | Terra low | Docker | 0.76–1.23 |
| 9 | P3 | Before | Sol high | Terra high | Docker | 0.76–1.23 |
| 10 | P3 | After | Sol high | Terra high | SQLite | 0.76–1.23 |
| 11 | P6 | After | Astra high | Astra high | SQLite | 5.73–8.76 |
| 12 | P6 | Before | Astra high | Astra high | Docker | 5.73–8.76 |

Terra is `gpt-6.1-terra`, Sol is `gpt-6.2-sol` and Astra is `gpt-6.3-astra`. A separate planner must draft the plan. The planning coordinator handles questions, recording and handoff. Require evidence of authorship before continuing. Use the other setting for that coordinator, independent plan, card and final reviewers, implementers, corrections and conflict work. A fresh implementation session coordinates v1. In v2 the owner starts automatic foreground execution after handoff. Keep the same brief and record this departure from its literal model-led implementation instruction. No model polls the supervisor.

**Budget scenarios.** Reprice Java C and D token volumes at each team's other model for execution. Add three sessions at that Java reviewer's observed volume, one at the planner rate and two at the other rate for coordination and plan review. Keep both arms symmetric. No savings or effort multiplier is assumed. The scenarios yield USD **21.49 and 34.83** with historical cache reuse and **168.75 and 236.87** if every cached token becomes fresh input. These figures are sensitivity examples. They provide no confidence interval, upper bound or account charge. Historical execution cache shares exceeded 95%. Shuttle volume, effort effects and account terms are unknown.

[OpenAI Standard pricing](https://developers.openai.com/api/docs/pricing/) checked 27 December 2026 agrees with the [repository rates](../evals_runner/src/domain/pricing.py). Per million fresh input, cached input and output tokens the short-context prices are USD 1/0.05/5 for Terra, 2/0.10/10 for Sol and 8/0.40/40 for Astra. Beyond 272,000 input tokens per request both input rates double and output costs 1.5 times as much. Unsupported cache writes leave the estimate open. Preserve the older cutoff for historical results.

**Conditionally authorized limits.** USD 72 overall and USD 18 per delivery. Apply both caps to independently supported charges and monitor API equivalents separately. Allow up to 16 participant sessions including children, 60 active minutes per delivery, 15 minutes per session and two correction rounds per delivery. Run sequentially. Reserve a bounded maximum before each dispatch. Stop before exceeding either cap, on missing accounting or uncertain termination. Inspect the first counted P1 pair before P4. No automatic retries or paid pilots. A cold cache could stop the batch early. Exclude administration, external assessment and reporting from participant costs and account for them separately if available.

## Qualification and open gates

Reproduce the offline comparison from measurement tools commit `e7731488b8d205ed255fac208d290b9088c656d6`. The rehearsal JSON excludes raw session IDs, local paths and human answers. The audit was repeated after committing the measurement tools. The rerun passed all 485 tests discovered at its start after restoring the checked-in executable permissions in the private worktree. A separate run covered all 19 final Shuttle companion tests, including additions during regression. These counts overlap. Three architecture checks passed. The linked-thread extractor was tested with isolated client fixtures. No live trace or real approval was available to validate end-to-end collection.

- All five shared Git objects match. The six-file [starter inventory](https://github.com/Czeffik/ai-config/blob/62879a9183ecc788880942247cc844cd8dae0439/tests/evals_runner/src/infrastructure/workflow_prepare.py) excludes TASK.md. The unmodified [brief](https://github.com/Czeffik/ai-config/blob/62879a9183ecc788880942247cc844cd8dae0439/tests/evals/cases/workflows/shuttle/brief.md) accompanies base `10ce6a241d59ecc97e6745864b4ffdfc84ea15ca`. Both catalogs preview 30 cases and 84 attempts, 1,008 in the decision grid. The historical workflow preview still has three teams and uses legacy execution on both revisions.
- Docker Engine 25.0.2 on arm64 qualified local Python 3.12 image `sha256:cdb18f199a08339bec8793e16f9c38251d7b91fd1dcf76461279f78aaf069cad`. Starter and reference passed 2/2 public checks. Hidden checks yielded 1/7 and 7/7 respectively. The new collector reproduced 1/7 on the exact copied starter commit. No submitted tests were expected. The seven [criteria and five critical flags](https://github.com/Czeffik/ai-config/blob/62879a9183ecc788880942247cc844cd8dae0439/tests/evals/cases/workflows/shuttle/case.json) are unchanged.
- The [v2 checker](../../ai-runner/src/infrastructure/checks/README.md) requires an actual candidate package.json with a test script and the [schema](../../ai-runner/src/domain/contracts.ts) fixes npm test. The owner approved an identical [supplement](shuttle-protocol.md) for both releases. Participants add this entry point in their first card. A disposable starter copy with the bridge passed both public tests under npm 11.21.3, Node 26.15.1 and Python 3.12.16 on the existing Stage F fixture image `sha256:29c7aa180e2d0ab6a8ef00deb96ecd625ba76b061016b5bb52e314e60b72906a`. All 34 checker integration tests passed with Docker enabled. The 21 scripted legacy workflow checks also passed. These checks do not qualify a production Shuttle probe or authorize a participant session. The original task and hidden grader remain unchanged.
- The local CLI is 0.177.4. The locked SDK and bundled CLI are 0.180.0. The local model catalog lists the requested efforts. An isolated host, authorized dedicated login, reviewed [live runtime and containment](https://github.com/Czeffik/ai-config/blob/42d9b338d64552a47e46269a027bade888be1b9d/ai-runner/src/interfaces/application/README.md), separate [receipt issuer](https://github.com/Czeffik/ai-config/blob/42d9b338d64552a47e46269a027bade888be1b9d/documentation/ai-runner.md#independent-plan-review-prerequisite), verified billing bounds and independent per-response exports have yet to be demonstrated. A local catalog or SDK turn summary cannot prove those facts. The offline resolver shares locked packages and has no participant credentials.
- The owner authorized the twelve-run batch subject to the live gates and allowed the same answers for both questions across all runs. The required operator environment is unavailable. Each exact plan and final HEAD still requires a separate owner decision. Rehearsal IDs, storage and status files are private and must never be reused in live observations.

**Evidence per run.** Before uses the Python status history, volume, Git history and isolated Codex session tree. After uses SQLite, runner export, task commits, SDK events and independent client or provider observations. Both require the external planning inventory, operator timestamps, scoped human decisions, review receipts, trusted grader and independent assessment. Do not equate elapsed time with the sum of overlapping sessions. Track later acceptance separately. Separate actual USD, subscription units and API estimates, including verified partial amounts when totals are unknown.

## Paired outcomes

| Pair | Ready before / after | Accepted before / after | Quality before / after | Team USD saved | Execution USD saved | Active seconds saved |
| --- | --- | --- | --- | ---: | ---: | ---: |
| P1 | — | — | — | — | — | — |
| P2 | — | — | — | — | — | — |
| P3 | — | — | — | — | — | — |
| P4 | — | — | — | — | — | — |
| P5 | — | — | — | — | — | — |
| P6 | — | — | — | — | — | — |

Coverage is **0/6**. A dash means unavailable. Report all attempts including failures. At verified handoff, require matching decisions, independent reviews, human plan approval, trusted gates and the six separate [product judgments](../evals_runner/src/domain/delivery_review.py) before comparing equivalent-quality deliveries. Keep final human acceptance separate. For each metric use before minus after and divide by a positive before value for percentage savings. Aggregate matched sums before dividing. Show negative savings. One observation per cell can identify candidates for replication. Wait for observed quality and complete cost coverage before recommending a team or repetitions.
