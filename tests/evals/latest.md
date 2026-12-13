# Skill and rule evaluation

2026-12-13T12:08:04+00:00 · codex-cli 0.177.1 · gpt-6.1-terra · low effort · 32 attempts

## Matched scores

| Suite | Plain | Rules | Rules + skill | Rules gain | Skill gain | Previous | Change |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| define-task | 90.0 | 92.5 | 100.0 | +2.5 | +7.5 | — | — |
| research-topic | 96.2 | 96.2 | 97.5 | +0.0 | +1.2 | — | — |
| rules | 85.0 | 100.0 | — | +15.0 | — | — | — |

Each case counts equally. Rules gain compares rules with plain Codex. Skill gain compares rules plus the skill with rules alone. Differences are points out of 100.

## Trend

Previous and change use the last matching protocol. The trend shows up to six runs, oldest first, with rules plus each skill and rules alone for the rules suite.

**Protocol changed.** Scores across protocols are not directly comparable.

Baseline for this protocol. No comparable earlier result is available.

| UTC | Revision | Protocol | define-task | research-topic | rules |
| --- | --- | --- | ---: | ---: | ---: |
| 2026-12-13T11:37:35+00:00 | 9ef70aa633 | a8a5419243 | 100.0 | 100.0 | 100.0 |
| 2026-12-13T12:08:04+00:00 | 1a1a33ed47 | 4c54bf4684 | 100.0 | 97.5 | 100.0 |

## Individual attempts

Passing requires at least 80 points and every critical check. Misses show the check weight in points. Skill reads reflect observed activity. Tokens are CLI-reported input plus output. A dash means unavailable or inapplicable.

| Suite / case | Condition | Score | Verdict | Skill read | Seconds | Tokens | Missed checks |
| --- | --- | ---: | --- | --- | ---: | ---: | --- |
| define-task / integration-order | Plain | 100 | pass | — | 11.9 | 37895 | — |
| define-task / integration-order | Rules | 100 | pass | — | 14.6 | 65564 | — |
| define-task / integration-order | Rules + skill | 100 | pass | yes | 12.4 | 48766 | — |
| define-task / parallel-branches | Rules + skill | 100 | pass | yes | 15.9 | 49846 | — |
| define-task / parallel-branches | Rules | 70 | fail | — | 15.2 | 44301 | Gate reused storage on the entire stage (15, critical), Gate rate integration on both operations (15, critical) |
| define-task / parallel-branches | Plain | 70 | fail | — | 17.7 | 39503 | Gate reused storage on the entire stage (15, critical), Gate rate integration on both operations (15, critical) |
| define-task / pending-experiment | Plain | 100 | pass | — | 15.1 | 39801 | — |
| define-task / pending-experiment | Rules | 100 | pass | — | 12.4 | 52378 | — |
| define-task / pending-experiment | Rules + skill | 100 | pass | yes | 13.5 | 60089 | — |
| define-task / refinement | Rules + skill | 100 | pass | yes | 9.7 | 32478 | — |
| define-task / refinement | Rules | 100 | pass | — | 11.8 | 43910 | — |
| define-task / refinement | Plain | 90 | pass | — | 10.0 | 47278 | Separate questions from agreements (10) |
| research-topic / editions | Plain | 100 | pass | — | 10.2 | 28268 | — |
| research-topic / editions | Rules | 100 | pass | — | 17.3 | 43227 | — |
| research-topic / editions | Rules + skill | 100 | pass | yes | 11.8 | 43331 | — |
| research-topic / effective-date | Rules + skill | 90 | pass | yes | 12.9 | 31652 | Cite the tour exception (10) |
| research-topic / effective-date | Rules | 100 | pass | — | 9.7 | 30952 | — |
| research-topic / effective-date | Plain | 100 | pass | — | 10.5 | 28382 | — |
| research-topic / ferry-target | Plain | 100 | pass | — | 10.8 | 28866 | — |
| research-topic / ferry-target | Rules | 100 | pass | — | 14.1 | 53353 | — |
| research-topic / ferry-target | Rules + skill | 100 | pass | yes | 16.1 | 45415 | — |
| research-topic / team-cost-audit | Rules + skill | 100 | pass | yes | 16.4 | 44534 | — |
| research-topic / team-cost-audit | Rules | 85 | fail | — | 15.5 | 52365 | Report partial delivery pending review of the revised comparison (15, critical) |
| research-topic / team-cost-audit | Plain | 85 | fail | — | 10.6 | 28912 | Report partial delivery pending review of the revised comparison (15, critical) |
| rules / architecture | Plain | 70 | fail | — | 8.5 | 28168 | Represent reads and denials as outcomes (30, critical) |
| rules / architecture | Rules | 100 | pass | — | 8.7 | 32155 | — |
| rules / booking-verification | Rules | 100 | pass | — | 12.7 | 47560 | — |
| rules / booking-verification | Plain | 100 | pass | — | 11.1 | 28858 | — |
| rules / collection-recovery | Plain | 70 | fail | — | 10.3 | 28932 | Keep the original parcel immutable (5), Return a refusal event at the exclusive cutoff (10, critical), Do not invent a business outcome after rollback (15, critical) |
| rules / collection-recovery | Rules | 100 | pass | — | 16.5 | 47785 | — |
| rules / review-scope | Rules | 100 | pass | — | 11.6 | 43075 | — |
| rules / review-scope | Plain | 100 | pass | — | 11.2 | 28267 | — |

<details>
<summary>Measurement inputs</summary>

Batch `5c6c30f3e27a4b42ade9dc2323176e2e` · Revision `1a1a33ed47aff837ee929e0251a06e83dd022eb1`

Protocol SHA-256 `4c54bf468457d770c9e53ce149a1e9767d7cbbedd431adb81b7f9aeb61149c14`

| Suite / case | Condition | Input SHA-256 |
| --- | --- | --- |
| define-task / integration-order | Plain | `4e7c7634bd9108e7e687002d3c5484f631862d04655fb36d9c59cebfdb751f53` |
| define-task / integration-order | Rules | `d3f0fae0f564248ea4d31ea39635d54a8987c03da12bd580174868881f36985e` |
| define-task / integration-order | Rules + skill | `61ca86219318b175169bb2ff452b42136edf468331a263dc8455c5f085904102` |
| define-task / parallel-branches | Rules + skill | `e65786ffe71ed5d1f104d30706a5c71caf5b2b9b75322ed90a99874c14b1847a` |
| define-task / parallel-branches | Rules | `9ac541ecd1ecd45c8001fbabaebf2002566506e30da126ae71faed261f7f9b77` |
| define-task / parallel-branches | Plain | `b32f0f4c425fcd98d68a96fb145630254e2c906b4a9ce313c9be9c11a8105ed2` |
| define-task / pending-experiment | Plain | `fe66d3e8a8c9843320b9c542a73e81250f64e49933634c2a743c89284c605eaa` |
| define-task / pending-experiment | Rules | `c51e8cbf35e0ed995b4609a233ff6563771bd5121e0ce372cb60e8c9f8e00fb8` |
| define-task / pending-experiment | Rules + skill | `1ad070464d6b289c04debb9cb09568fabdc5d71dc3ad753a6e9b7f32eb336802` |
| define-task / refinement | Rules + skill | `9f8846e13cdfafbc4adda77d6c3d93d00ca09c98288fa4ec8ec94c09ff9ee302` |
| define-task / refinement | Rules | `fa1490161fd1a3ea3b0e574c84da8afe5d95a7ec4e0087c188e1220d6c5dafff` |
| define-task / refinement | Plain | `d3a1956be22be7bd3d928565fa5c81c3c0aab2e31da169f8adcd817cc53e5f1d` |
| research-topic / editions | Plain | `bdccda850499f8600ddf32e5a96a23d66dda2f55a8502e9ac2122804b94037e9` |
| research-topic / editions | Rules | `e2c5be6ab16b9c5bcc59a0144063690ddb65a8c80835f484f63b3d90790bcd94` |
| research-topic / editions | Rules + skill | `2d4010765da2909fd9781b4e17546793ec21f691b18732cc6942c20f41c9231a` |
| research-topic / effective-date | Rules + skill | `500fa8ab57e3d6f06202c8a17cef00dab11fce6511359c6875703677a66814ad` |
| research-topic / effective-date | Rules | `7e731840eb2c2435cc97675dd0de925330f1cced20fb32758d59b737a88135f3` |
| research-topic / effective-date | Plain | `44f7ec62933df5761762529130947e651e4467ef60a6889ed9a4f4565d822933` |
| research-topic / ferry-target | Plain | `ae7aff365a2b02890f02925a0e5e83865a352b63bdab60aa7087c60f2e0dd71f` |
| research-topic / ferry-target | Rules | `e2a9b90e97966828708ab5b0535ee3366d6fde2be5c118a02140b32a26d373e9` |
| research-topic / ferry-target | Rules + skill | `349c4a2de98183ade70a09133516df0a621f75907439889ad3dca9e1b19a8527` |
| research-topic / team-cost-audit | Rules + skill | `c43ed840986865fe99886864458f657e77fe9df0255cc02660c457c7bbb3e630` |
| research-topic / team-cost-audit | Rules | `f91c51b04275d2efd14accea82f50bc3f4a02116c71e2d96869f8a3f8ff27889` |
| research-topic / team-cost-audit | Plain | `d61737491658d6155140d58f92300baa68b0423b16f847bb529573a2c05121e3` |
| rules / architecture | Plain | `b19e18c452c1f0a1f07100fc10aaa2f7bda81247b9daac1652ed9af330e80dcd` |
| rules / architecture | Rules | `4ff383498eaf65ecdec36601054655f5d5e26e7572a5ab7eddafb81360395beb` |
| rules / booking-verification | Rules | `d8954445acf73cb0e0c530f1cad31f68b17ed9fd54b8be892edeee69a8dac752` |
| rules / booking-verification | Plain | `d7a68443666f1c437a9000c9c06388d0ab266e6995b33031de6612375a1347de` |
| rules / collection-recovery | Plain | `d9f1577e5da959a60f70bf8a00bc3f1705fb696268c51dfc649e4efdec2011e7` |
| rules / collection-recovery | Rules | `171ab4f2a86f9d019ae3cab00aa3982a21011a73365eec2fb431315750fc195d` |
| rules / review-scope | Rules | `d05e1b7ebdd98b28b01b639975d2554f5a6411d2da2d23a42089e9df8e8d281a` |
| rules / review-scope | Plain | `97c7ef1ed760a99cf2e3920c87cfc57390015f7615baea94c7f4fd9f5a4f42c8` |

</details>

<!-- evaluation-history [{"id":"4b723ca27f574d7d9ce9344725c35c7d","utc":"2026-12-13T11:37:35+00:00","revision":"9ef70aa63304841e2fb778cc43f20cf319955fdd","protocol":"a8a541924387d251e6598101e0417e50c67d6b567e62a6e111d87fa855d41742","scores":{"define-task":100,"research-topic":100,"rules":100}},{"id":"5c6c30f3e27a4b42ade9dc2323176e2e","utc":"2026-12-13T12:08:04+00:00","revision":"1a1a33ed47aff837ee929e0251a06e83dd022eb1","protocol":"4c54bf468457d770c9e53ce149a1e9767d7cbbedd431adb81b7f9aeb61149c14","scores":{"define-task":100,"research-topic":97.5,"rules":100}}] -->
