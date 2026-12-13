# Skill and rule evaluation

2026-12-13T11:37:35+00:00 · codex-cli 0.177.1 · gpt-6.1-terra · low effort · 16 attempts

## Matched scores

| Suite | Plain | Rules | Rules + skill | Rules gain | Skill gain | Previous | Change |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| define-task | 95.0 | 100.0 | 100.0 | +5.0 | +0.0 | — | — |
| research-topic | 100.0 | 100.0 | 100.0 | +0.0 | +0.0 | — | — |
| rules | 85.0 | 100.0 | — | +15.0 | — | — | — |

Each case counts equally. Rules gain compares rules with plain Codex. Skill gain compares rules plus the skill with rules alone. Differences are points out of 100.

## Trend

Previous and change use the last matching protocol. The trend shows up to six runs, oldest first, with rules plus each skill and rules alone for the rules suite.

Baseline for this protocol. No comparable earlier result is available.

| UTC | Revision | Protocol | define-task | research-topic | rules |
| --- | --- | --- | ---: | ---: | ---: |
| 2026-12-13T11:37:35+00:00 | 9ef70aa633 | a8a5419243 | 100.0 | 100.0 | 100.0 |

## Individual attempts

Passing requires at least 80 points and every critical check. Misses show the check weight in points. Skill reads reflect observed activity. Tokens are CLI-reported input plus output. A dash means unavailable or inapplicable.

| Suite / case | Condition | Score | Verdict | Skill read | Seconds | Tokens | Missed checks |
| --- | --- | ---: | --- | --- | ---: | ---: | --- |
| define-task / integration-order | Plain | 100 | pass | — | 12.0 | 38139 | — |
| define-task / integration-order | Rules | 100 | pass | — | 11.6 | 43344 | — |
| define-task / integration-order | Rules + skill | 100 | pass | yes | 11.9 | 32539 | — |
| define-task / refinement | Rules + skill | 100 | pass | yes | 9.9 | 33018 | — |
| define-task / refinement | Rules | 100 | pass | — | 12.0 | 44132 | — |
| define-task / refinement | Plain | 90 | pass | — | 11.0 | 28380 | Separate questions from agreements (10) |
| research-topic / editions | Plain | 100 | pass | — | 8.4 | 28285 | — |
| research-topic / editions | Rules | 100 | pass | — | 11.3 | 30950 | — |
| research-topic / editions | Rules + skill | 100 | pass | yes | 13.0 | 44411 | — |
| research-topic / effective-date | Rules + skill | 100 | pass | yes | 8.4 | 31671 | — |
| research-topic / effective-date | Rules | 100 | pass | — | 16.6 | 42648 | — |
| research-topic / effective-date | Plain | 100 | pass | — | 9.8 | 28365 | — |
| rules / architecture | Plain | 70 | fail | — | 11.4 | 28569 | Represent reads and denials as outcomes (30, critical) |
| rules / architecture | Rules | 100 | pass | — | 10.2 | 32184 | — |
| rules / review-scope | Rules | 100 | pass | — | 8.0 | 31165 | — |
| rules / review-scope | Plain | 100 | pass | — | 8.7 | 28215 | — |

<details>
<summary>Measurement inputs</summary>

Batch `4b723ca27f574d7d9ce9344725c35c7d` · Revision `9ef70aa63304841e2fb778cc43f20cf319955fdd`

Protocol SHA-256 `a8a541924387d251e6598101e0417e50c67d6b567e62a6e111d87fa855d41742`

| Suite / case | Condition | Input SHA-256 |
| --- | --- | --- |
| define-task / integration-order | Plain | `4e7c7634bd9108e7e687002d3c5484f631862d04655fb36d9c59cebfdb751f53` |
| define-task / integration-order | Rules | `d3f0fae0f564248ea4d31ea39635d54a8987c03da12bd580174868881f36985e` |
| define-task / integration-order | Rules + skill | `61ca86219318b175169bb2ff452b42136edf468331a263dc8455c5f085904102` |
| define-task / refinement | Rules + skill | `9f8846e13cdfafbc4adda77d6c3d93d00ca09c98288fa4ec8ec94c09ff9ee302` |
| define-task / refinement | Rules | `fa1490161fd1a3ea3b0e574c84da8afe5d95a7ec4e0087c188e1220d6c5dafff` |
| define-task / refinement | Plain | `d3a1956be22be7bd3d928565fa5c81c3c0aab2e31da169f8adcd817cc53e5f1d` |
| research-topic / editions | Plain | `bdccda850499f8600ddf32e5a96a23d66dda2f55a8502e9ac2122804b94037e9` |
| research-topic / editions | Rules | `e2c5be6ab16b9c5bcc59a0144063690ddb65a8c80835f484f63b3d90790bcd94` |
| research-topic / editions | Rules + skill | `2d4010765da2909fd9781b4e17546793ec21f691b18732cc6942c20f41c9231a` |
| research-topic / effective-date | Rules + skill | `500fa8ab57e3d6f06202c8a17cef00dab11fce6511359c6875703677a66814ad` |
| research-topic / effective-date | Rules | `7e731840eb2c2435cc97675dd0de925330f1cced20fb32758d59b737a88135f3` |
| research-topic / effective-date | Plain | `44f7ec62933df5761762529130947e651e4467ef60a6889ed9a4f4565d822933` |
| rules / architecture | Plain | `b19e18c452c1f0a1f07100fc10aaa2f7bda81247b9daac1652ed9af330e80dcd` |
| rules / architecture | Rules | `4ff383498eaf65ecdec36601054655f5d5e26e7572a5ab7eddafb81360395beb` |
| rules / review-scope | Rules | `d05e1b7ebdd98b28b01b639975d2554f5a6411d2da2d23a42089e9df8e8d281a` |
| rules / review-scope | Plain | `97c7ef1ed760a99cf2e3920c87cfc57390015f7615baea94c7f4fd9f5a4f42c8` |

</details>

<!-- evaluation-history [{"id":"4b723ca27f574d7d9ce9344725c35c7d","utc":"2026-12-13T11:37:35+00:00","revision":"9ef70aa63304841e2fb778cc43f20cf319955fdd","protocol":"a8a541924387d251e6598101e0417e50c67d6b567e62a6e111d87fa855d41742","scores":{"define-task":100,"research-topic":100,"rules":100}}] -->
