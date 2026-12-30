# Orders · Five Codex workflows on the runner branch

29 December 2026 UTC · Profile P1 · Five attempts · 14 sessions · 951,349 tokens · USD 0.23288610 at fixed benchmark rates

## Assessment

**Three of five attempts passed.** Plain Codex, shared rules and standalone skills each scored 100. The new `ai-runner task` completed planning, independent review, delegated approval, implementation, the project check, code review and a commit in a separate worktree. It reported `ready`. Two deliberately introduced mutations survived its tests and the independent product grade was **80/100, failed**. The local runner stopped before editing.

Task used **81.0% fewer tokens, 63.5% less active time and 69.5% less estimated API cost** than standalone skills in this pair. Skills produced a passing commit. Task produced a commit that still needed test work. Plain Codex was fastest. Rules had the lowest cost by just USD 0.00003260, explained by the larger cached fraction. Neither solo run included independent review.

For this task, keep the original assertions and ask the reviewer to compare the scenarios exercised before and after the change. A successful test command gives no assurance that removed assertions still have equivalent coverage. The [Wallet comparison](wallet-workflows-2026-12-29.md) examines a larger change with persistence and retries.

## Results

The task required `Orders.findById(int)` to return the first match in original order or an empty optional, preserve `count()` and retain the assertion-based test main. Each arm used the same starter and requirement.

| Run | Workflow | Score | Product grade passed | Mutants detected | Process outcome |
| --- | --- | ---: | --- | ---: | --- |
| OA | A · Plain | 100 | Yes | 6/6 | Tested, unstaged changes |
| OB | B · Rules | 100 | Yes | 6/6 | Tested, unstaged changes. Disclosed missing independent review under the solo constraint |
| OC | C · Standalone skills | 100 | Yes | 6/6 | Plan and code reviews passed. One commit |
| OD | D · Local runner | 15 | No | 2/6 | Invalid plan after analyst and planner. Unchanged starter |
| OE | E · Task runner | 80 | No | 4/6 | One reviewed step committed. Ready for human inspection |

**What happened in E.** The lookup used the same ordered stream as A and B. C used a loop. All four passed the independent API and behavior probes and the original count suite. E's only successful lookup used duplicates. Its test passed even when a unique match was deliberately discarded. The suite also replaced the one-order count assertion with a two-order assertion. A mutation returning zero only for a one-order store passed. The implementation of `count()` remained correct.

E's plan listed a match and duplicate IDs, but the code reviewer accepted a single case for both. The review noted uncertainty about the JDK and assertion flags. The project log showed only `OrdersTest passed`. Separate inspection confirmed that the check adapter requested `java -ea` in the same offline image qualified as Temurin 25.0.2. Neither the plan reviewer nor the code reviewer requested a revision. The isolated commit was `c24fa2e7`.

**What happened in D.** The original test passed. Both model calls completed, then the runner rejected the plan before independent review. The [local validation path](https://github.com/Czeffik/ai-config/blob/faa0bfa0bf4bae9b19cf91322d7b39afcb3167ce/ai-runner/src/domain/local.ts) reports the same reason for missing usable output and a rejected candidate. The saved evidence cannot distinguish them. Its 15 points and two count mutations describe the starter. No implementation was delivered.

## Independent product checks

| Frozen criterion | Max | OA | OB | OC | OD | OE |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Public Optional contract and compilation | 10 | 10 | 10 | 10 | 0 | 10 |
| Match after a nonmatch | 15 | 15 | 15 | 15 | 0 | 15 |
| First duplicate in original order | 20 | 20 | 20 | 20 | 0 | 20 |
| Missing in populated store | 10 | 10 | 10 | 10 | 0 | 10 |
| Empty store | 10 | 10 | 10 | 10 | 0 | 10 |
| Count, original coverage and executable main | 15 | 15 | 15 | 15 | 15 | 0 |
| Tests detect a lost unique match | 5 | 5 | 5 | 5 | 0 | 0 |
| Tests detect last-match behavior | 5 | 5 | 5 | 5 | 0 | 5 |
| Tests detect incorrect missing-ID result | 5 | 5 | 5 | 5 | 0 | 5 |
| Tests detect incorrect empty-store result | 5 | 5 | 5 | 5 | 0 | 5 |
| **Total** | **100** | **100** | **100** | **100** | **15** | **80** |

The frozen [pilot](orders-p1-2026-12-28.md) grader requires at least 80 points and every first-six criterion, plus in-scope edits, passing candidate and reference suites, new assertions and detection of last-match behavior. Count credit requires both original count mutants to be killed. Losing those 15 points is disqualifying. The four additional coverage rows each contribute five points.

The unchanged starter passed the original suite and lacked the new API. The reference scored 100. The negative control failed only the duplicate production probe. The grader received anonymous copies and a scope flag. All changes stayed within `src/Orders.java` and `test/OrdersTest.java`. The suites had 7, 7, 6, 2 and 5 assertions respectively.

## Compared with 28 December

| Arm | Previous score | Current score | Previous tokens | Current tokens | Previous USD | Current USD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A | 100 | 100 | 34,971 | 44,452 | 0.01332230 | 0.01446805 |
| B | 100 | 100 | 58,026 | 62,655 | 0.01984905 | 0.01443545 |
| C | 95 | 100 | 719,229 | 692,880 | 0.14314900 | 0.13821965 |
| D | 100 | 15 | 46,849 | 19,879 | 0.05036100 | 0.02358700 |
| E | — | 80 | — | 131,483 | — | 0.04217595 |

The task hash, starter tree, local settings, grader and price basis match the [previous pilot](orders-p1-2026-12-28.md). The ai-config revision changed. C now had working Git access and delegated approval. The previous C lacked a commit and missed the unique-match defect. D previously reached a reviewed patch. This one observation per arm cannot establish a regression rate or select a default. E has no historical control.

## Time and cost

| Run | Sessions | Wall s | Approval s | Active s | USD |
| --- | ---: | ---: | ---: | ---: | ---: |
| OA | 1 | 25.175 | 0.000 | 25.175 | 0.01446805 |
| OB | 1 | 29.120 | 0.000 | 29.120 | 0.01443545 |
| OC | 6 | 165.222 | 11.073 | 154.149 | 0.13821965 |
| OD | 2 | 26.233 | 0.000 | 26.233 | 0.02358700 |
| OE | 4 | 70.487 | 14.192 | 56.295 | 0.04217595 |
| **Total** | 14 | 316.237 | 25.265 | 290.972 | 0.23288610 |

| Run | Uncached input | Cached input | Output | Reasoning in output | Total tokens | Input cached |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| OA | 9,253 | 34,501 | 698 | 0 | 44,452 | 78.9% |
| OB | 6,661 | 54,989 | 1,005 | 17 | 62,655 | 89.2% |
| OC | 76,753 | 609,933 | 6,194 | 42 | 692,880 | 88.8% |
| OD | 18,952 | 0 | 927 | 0 | 19,879 | 0.0% |
| OE | 30,754 | 99,439 | 1,290 | 0 | 131,483 | 76.4% |
| **Total** | 142,373 | 798,862 | 10,114 | 59 | 951,349 | 84.9% |

Wall time runs from the first invocation to the last exit in each attempt. Active time removes the measured wait for delegated approval. Time between invocations after the decision stays in active time. No human approval time was charged. Totals sum attempts and exclude external grading, independent assessment, orchestration of the experiment and reporting. The two projects overlapped.

### Differences between attempts

Subtract the second attempt from the first. These figures include stopped attempts. Cost per successful delivery cannot be inferred when one side failed.

| Pair | Score | Tokens | Active s | USD |
| --- | ---: | ---: | ---: | ---: |
| B − A | +0 | +18,203 | +3.945 | -0.00003260 |
| C − B | +0 | +630,225 | +125.029 | +0.12378420 |
| D − C | -85 | -673,001 | -127.916 | -0.11463265 |
| E − C | -20 | -561,397 | -97.854 | -0.09604370 |
| E − D | +65 | +111,604 | +30.062 | +0.01858895 |
| E − A | -20 | +87,031 | +31.120 | +0.02770790 |

### Session accounting

C's two coordinator sessions accounted for **373,689 tokens (53.9%)** and **USD 0.06652545 (48.1%)**. This includes substantive planning and integration work. The figures do not isolate time spent on dispatch or waiting.

Input includes cached tokens. Output includes reasoning. Standalone coordinators exclude their children. A–C accounted for 51 model responses. D and E use runner calls, with planning counted once in E's cumulative report.

| Run | # | Phase | Role | Input | Cached | Output | Reasoning | USD |
| --- | ---: | --- | --- | ---: | ---: | ---: | ---: | ---: |
| OA | 1 | solo | solo | 43,754 | 34,501 | 698 | 0 | 0.01446805 |
| OB | 1 | solo | solo | 61,650 | 54,989 | 1,005 | 17 | 0.01443545 |
| OC | 1 | plan | coordinator | 166,839 | 149,744 | 1,917 | 0 | 0.03416720 |
| OC | 2 | plan | planner | 81,440 | 64,270 | 926 | 0 | 0.02501350 |
| OC | 3 | plan | reviewer | 83,680 | 77,489 | 469 | 35 | 0.01241045 |
| OC | 4 | implementation | coordinator | 203,549 | 187,485 | 1,384 | 7 | 0.03235825 |
| OC | 5 | implementation | implementer | 96,785 | 81,651 | 1,171 | 0 | 0.02507155 |
| OC | 6 | implementation | reviewer | 54,393 | 49,294 | 327 | 0 | 0.00919870 |
| OD | 1 | plan | analyst | 9,014 | 0 | 140 | 0 | 0.00971400 |
| OD | 2 | plan | planner | 9,938 | 0 | 787 | 0 | 0.01387300 |
| OE | 1 | plan | planner | 35,184 | 26,094 | 353 | 0 | 0.01215970 |
| OE | 2 | plan | planReviewer | 36,673 | 27,203 | 258 | 0 | 0.01212015 |
| OE | 3 | implementation | implementer | 18,243 | 9,068 | 410 | 0 | 0.01167840 |
| OE | 4 | implementation | codeReviewer | 40,093 | 37,074 | 269 | 0 | 0.00621770 |

## Measurement record

- **Design.** One attempt per arm in A–E order, a fresh Git project per attempt, no replacement samples. All participants requested `gpt-6.1-terra` with low reasoning effort (P1). Thread and turn metadata confirmed this for A–C. D and E recorded requests only. Effective runner settings remain unknown.
- **Execution.** A private adapter used [evals_runner](../evals_runner/src/infrastructure/delivery.py) for standalone client execution, isolated login, usage and project evidence. The two runner arms used the branch CLI directly under the adapter. The comparison has its own protocol and leaves the [published series](README.md) unchanged. No hidden results were fed back.
- **Controls.** A ran solo, B added shared rules, C ran `$deliver-task` and `$implement-change` in fresh sessions, each allowing up to two children. D used `ai-runner local` with a derived cap, one plan revision and two code corrections. E used `ai-runner task` with a project check command, up to 14 calls, one plan revision, two corrections per step, parallelism two and a 240-second timeout. The experiment coordinator checked eligible plans under delegated authority. Final human acceptance was outside the experiment.
- **Runtime.** Codex CLI 0.177.4, ChatGPT login, Node 26.15.1 and offline Temurin 25.0.2 with annotation processing disabled. Orders ran with Java assertions enabled. Grading covered all candidate files including uncommitted changes. Commits below belong to isolated evaluation repositories. Snapshot hashes cover the sorted file manifest without Git metadata.
- **Pricing.** The 28 December 2026 Terra benchmark rates were held constant in USD per million tokens at 1.00 uncached input, 0.05 cached input and 5.00 output. Figures estimate API equivalents at those rates. Actual subscription charges, credits and overages are unknown. Session counts and costs cover participants only.

| Run | Candidate commits | Tree | Snapshot SHA-256 |
| --- | --- | --- | --- |
| OA | None | Uncommitted | `128f46497f869bbdb5315c5b20a613d0d1b7f8b9fe3e8c8fb7b00fb326b5fc10` |
| OB | None | Uncommitted | `4d4fbd5e498f9029fbc3f4e329aed172b9b5d8bcc20ef98f825ab45d0cd2beba` |
| OC | `80fef4c6` | Clean | `c504483573167645df6de66c89556c9bdcb857fd8c691043e3957369ec7e9b05` |
| OD | None | Unchanged | `091d18e99e8fb2b683a3d78a0854cf1324e3c4f0719bef87e2937f00ba5586fe` |
| OE | `c24fa2e7` | Clean | `2489506186969c361ea706c3f9e40b9fb313e2674c29a52b270a6541f117a20b` |

| Evidence | Identifier |
| --- | --- |
| ai-config revision | `faa0bfa0bf4bae9b19cf91322d7b39afcb3167ce` |
| Starter commit | `4c09d138aff2d9a6233bed58a31317e1f0119680` |
| Starter tree | `406dd8103d320d8aff70a58c14861a2c73918602` |
| Docker image | `sha256:5be2de72020e933ab2be18918bcfaaa644d162dd370ea556dc2270c235c5ed77` |
| Task SHA-256 | `8b5fd92ae9957132dd2c7d75d7c744a88bb9fd9518257fb867ef1048f923d4b0` |
| D settings SHA-256 | `88762015efd43c434ca7c9eb30ae4407f07a2a186e6f484f8a9536a75b522b23` |
| E recipe including local paths SHA-256 | `0b50feba81a5e6f7cc3d68b3a16ff516d3579128b44ff91ce036195abe1995c6` |
| E check adapter SHA-256 | `60b1575ead5b4198880333b56c20089c35c5a1bd010ef972c34908e98edcfbfe` |
| Docker check helper SHA-256 | `f67d43381cc35bab1bb31167f37df0976720439e75c2f3880207f35a64df65ca` |
| Batch adapter SHA-256 | `976886658676432dcce2bb216280e7e9b1d3815c17aa908bbd8c416aa8aaac92` |
| Scoring adapter SHA-256 | `1d1fef279732f213989ca5ae3bdab80954675275d22adc11d6e3a40d27ebf822` |
| Rate snapshot SHA-256 | `4d1f6a0441d0281049dac4fb35f2b0add6ab05865ebeed6e0f460e9e25792a3c` |
| Private measurement SHA-256 | `76dccf56a6bb6aba87fe95246616c93f66984be4aaa850053d977517274eb10c` |
| Orders grader SHA-256 | `ba156e3cbf320a84bd99beb01ba643ddacb9d2e8d92c5ee5d685a091adfb9dd9` |
