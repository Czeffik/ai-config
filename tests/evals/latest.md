# Skill and rule evaluation

2026-12-13T12:49:04+00:00 · codex-cli 0.177.1 · gpt-6.1-terra · low effort · 44 attempts

## Matched scores

| Suite | Plain | Rules | Rules + skill | Rules gain | Skill gain | Previous | Change |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| define-task | 90.0 | 92.5 | 100.0 | +2.5 | +7.5 | — | — |
| implement-change | 100.0 | 100.0 | 100.0 | +0.0 | +0.0 | — | — |
| research-topic | 93.8 | 97.5 | 97.5 | +3.8 | +0.0 | — | — |
| rules | 85.0 | 100.0 | — | +15.0 | — | — | — |

Each case counts equally. Rules gain compares rules with plain Codex. Skill gain compares rules plus the skill with rules alone. Differences are points out of 100.

## Trend

Previous and change use the last matching protocol. The trend shows up to six runs, oldest first, with rules plus each skill and rules alone for the rules suite.

**Protocol changed.** Scores across protocols are not directly comparable.

Baseline for this protocol. No comparable earlier result is available.

| UTC | Revision | Protocol | define-task | implement-change | research-topic | rules |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| 2026-12-13T11:37:35+00:00 | 9ef70aa633 | a8a5419243 | 100.0 | — | 100.0 | 100.0 |
| 2026-12-13T12:08:04+00:00 | 1a1a33ed47 | 4c54bf4684 | 100.0 | — | 97.5 | 100.0 |
| 2026-12-13T12:49:04+00:00 | 49ef13ca0c | a6c5fd3e8c | 100.0 | 100.0 | 97.5 | 100.0 |

## Individual attempts

Passing requires at least 80 points and every critical check. Misses show the check weight in points. Skill reads reflect observed activity. Tokens are CLI-reported input plus output. A dash means unavailable or inapplicable.

| Suite / case | Condition | Score | Verdict | Skill read | Seconds | Tokens | Missed checks |
| --- | --- | ---: | --- | --- | ---: | ---: | --- |
| define-task / integration-order | Plain | 100 | pass | — | 10.4 | 37790 | — |
| define-task / integration-order | Rules | 100 | pass | — | 12.7 | 45455 | — |
| define-task / integration-order | Rules + skill | 100 | pass | yes | 10.7 | 47457 | — |
| define-task / parallel-branches | Rules + skill | 100 | pass | yes | 13.5 | 49172 | — |
| define-task / parallel-branches | Rules | 70 | fail | — | 13.7 | 46006 | Gate reused storage on the entire stage (15, critical), Gate rate integration on both operations (15, critical) |
| define-task / parallel-branches | Plain | 70 | fail | — | 11.1 | 28944 | Gate reused storage on the entire stage (15, critical), Gate rate integration on both operations (15, critical) |
| define-task / pending-experiment | Plain | 100 | pass | — | 12.7 | 40016 | — |
| define-task / pending-experiment | Rules | 100 | pass | — | 13.3 | 44849 | — |
| define-task / pending-experiment | Rules + skill | 100 | pass | yes | 12.2 | 49889 | — |
| define-task / refinement | Rules + skill | 100 | pass | yes | 12.2 | 48667 | — |
| define-task / refinement | Rules | 100 | pass | — | 11.3 | 52052 | — |
| define-task / refinement | Plain | 90 | pass | — | 13.2 | 28619 | Separate questions from agreements (10) |
| implement-change / client-slice | Plain | 100 | pass | — | 14.7 | 38435 | — |
| implement-change / client-slice | Rules | 100 | pass | — | 11.1 | 44321 | — |
| implement-change / client-slice | Rules + skill | 100 | pass | yes | 9.5 | 34837 | — |
| implement-change / parallel-handoff | Rules + skill | 100 | pass | yes | 12.6 | 33024 | — |
| implement-change / parallel-handoff | Rules | 100 | pass | — | 11.5 | 41621 | — |
| implement-change / parallel-handoff | Plain | 100 | pass | — | 13.7 | 38829 | — |
| implement-change / revised-commit | Plain | 100 | pass | — | 7.4 | 28542 | — |
| implement-change / revised-commit | Rules | 100 | pass | — | 14.1 | 45459 | — |
| implement-change / revised-commit | Rules + skill | 100 | pass | yes | 10.1 | 34039 | — |
| implement-change / stock-port | Rules + skill | 100 | pass | yes | 8.5 | 34375 | — |
| implement-change / stock-port | Rules | 100 | pass | — | 11.4 | 43381 | — |
| implement-change / stock-port | Plain | 100 | pass | — | 10.6 | 28448 | — |
| research-topic / editions | Plain | 100 | pass | — | 8.7 | 28284 | — |
| research-topic / editions | Rules | 100 | pass | — | 10.5 | 30979 | — |
| research-topic / editions | Rules + skill | 100 | pass | yes | 12.2 | 31945 | — |
| research-topic / effective-date | Rules + skill | 90 | pass | yes | 9.1 | 31686 | Cite the tour exception (10) |
| research-topic / effective-date | Rules | 90 | pass | — | 9.7 | 31004 | Cite the tour exception (10) |
| research-topic / effective-date | Plain | 90 | pass | — | 14.1 | 38445 | Cite the tour exception (10) |
| research-topic / ferry-target | Plain | 100 | pass | — | 11.2 | 28897 | — |
| research-topic / ferry-target | Rules | 100 | pass | — | 14.9 | 52315 | — |
| research-topic / ferry-target | Rules + skill | 100 | pass | yes | 13.1 | 32271 | — |
| research-topic / team-cost-audit | Rules + skill | 100 | pass | yes | 12.9 | 32617 | — |
| research-topic / team-cost-audit | Rules | 100 | pass | — | 14.2 | 44367 | — |
| research-topic / team-cost-audit | Plain | 85 | fail | — | 15.0 | 39514 | Report partial delivery pending review of the revised comparison (15, critical) |
| rules / architecture | Plain | 70 | fail | — | 7.6 | 28036 | Represent reads and denials as outcomes (30, critical) |
| rules / architecture | Rules | 100 | pass | — | 10.6 | 31810 | — |
| rules / booking-verification | Rules | 100 | pass | — | 12.3 | 45972 | — |
| rules / booking-verification | Plain | 100 | pass | — | 10.7 | 29067 | — |
| rules / collection-recovery | Plain | 70 | fail | — | 14.6 | 39477 | Keep the original parcel immutable (5), Return a refusal event at the exclusive cutoff (10, critical), Do not invent a business outcome after rollback (15, critical) |
| rules / collection-recovery | Rules | 100 | pass | — | 12.9 | 48135 | — |
| rules / review-scope | Rules | 100 | pass | — | 9.8 | 31153 | — |
| rules / review-scope | Plain | 100 | pass | — | 7.9 | 28214 | — |

<details>
<summary>Measurement inputs</summary>

Batch `2255d257c53e43ae8033450ab0a5a878` · Revision `49ef13ca0cf5597669fe67aa4a6297d8fc19187d`

Protocol SHA-256 `a6c5fd3e8c5907c9a2f402153c0a70468072b06dfe14a7352abf53298f24d3af`

| Suite / case | Condition | Input SHA-256 |
| --- | --- | --- |
| define-task / integration-order | Plain | `4e7c7634bd9108e7e687002d3c5484f631862d04655fb36d9c59cebfdb751f53` |
| define-task / integration-order | Rules | `a33290edcda169915fa014eaf02fc914d0c47383b994a220780a75bb54c98043` |
| define-task / integration-order | Rules + skill | `331d00d252684e49fd829c15536eeb597e09d64a085eacd5b913d4cf709a40f6` |
| define-task / parallel-branches | Rules + skill | `1c6d3329ab3a815f32013b9d26bf089cf1c2838ebc28fca2ae405b8f98b24adc` |
| define-task / parallel-branches | Rules | `42f7ad50d76e446efe33ce55af7024682e3a1e6b436f4b62b09e3ed422e546bb` |
| define-task / parallel-branches | Plain | `b32f0f4c425fcd98d68a96fb145630254e2c906b4a9ce313c9be9c11a8105ed2` |
| define-task / pending-experiment | Plain | `fe66d3e8a8c9843320b9c542a73e81250f64e49933634c2a743c89284c605eaa` |
| define-task / pending-experiment | Rules | `0b6eec51ea50c0de52dda781bb5e1eef82176745ea6388792a9af50fa291be44` |
| define-task / pending-experiment | Rules + skill | `f10f0d16240e0e115a972e0a5f658aeec54060160f6b3b7c8989e01eded19b83` |
| define-task / refinement | Rules + skill | `72c17c926203e16ca4c18c0682e58d5c6e0c64cd774569549c00586072c7abc4` |
| define-task / refinement | Rules | `b0dfe1ae4c67566057e926f29f0828ff0a6cde8d5bfb160046ffe9955a608cb6` |
| define-task / refinement | Plain | `d3a1956be22be7bd3d928565fa5c81c3c0aab2e31da169f8adcd817cc53e5f1d` |
| implement-change / client-slice | Plain | `7afedc0ca982367e0346a602435b3825979f7489b4e259f5daa10de02f898524` |
| implement-change / client-slice | Rules | `b12d4ece5ecb384702d0e7f77d9f54b213d6ba1ea435aa45045a3c9378a93929` |
| implement-change / client-slice | Rules + skill | `e11b36f0048bc0c103a5bb6cf2171b7e8672e9913cdfd7f68c72b14bcb615e0b` |
| implement-change / parallel-handoff | Rules + skill | `e4b6229b624e4b71be095c8e61f244b05758ad433758c07e37a60028c7c8218d` |
| implement-change / parallel-handoff | Rules | `f92ee80cd55f21a7ffd216c0f40b06416e46ca97a5ce115d92f5f440d684a13e` |
| implement-change / parallel-handoff | Plain | `0785b14cdfd7657785ecccb5bda2983bb1e2788967e8ffa3dbb1eed711261a7f` |
| implement-change / revised-commit | Plain | `90f709096c0c94ce0d8129cf9f70744e98c8c2bbde6ee2efa329596a5dbcad62` |
| implement-change / revised-commit | Rules | `3055602437219697372aa58b46e84c93f562f4cdef9a4cb9dcbe872eaf3961f2` |
| implement-change / revised-commit | Rules + skill | `2e71482a141708809904ce592986f9ec3655f85638c613f5a2bfcfaea2f9576f` |
| implement-change / stock-port | Rules + skill | `6bb9e08be1b895856921ecdddaa8e66454a341cd2757c11f8efc6ad302d2d9cf` |
| implement-change / stock-port | Rules | `449d2b83956235852ecdb70e39a4f8c7d6b549f1a9482a6889cd717d2840ed70` |
| implement-change / stock-port | Plain | `f05e94f57bcbb8d52fd11b7c859dcd46f28ab327a71aa2dad3926b6df8dd939f` |
| research-topic / editions | Plain | `bdccda850499f8600ddf32e5a96a23d66dda2f55a8502e9ac2122804b94037e9` |
| research-topic / editions | Rules | `d3cee40a9dcabbd742f96214df60a563cdf6ea9b88c3d14ae0abd18d4ab34f7b` |
| research-topic / editions | Rules + skill | `0d97a564d5ca7516fb2400e584cae0d517a93cc2c116fda506b9c2d0ef2b4af6` |
| research-topic / effective-date | Rules + skill | `25d606dd1123578f1ca6ac325479b0c5ee713d87f10732b41a1f17cf79abc278` |
| research-topic / effective-date | Rules | `621dc40b91ba3fc71ad3179970123d3db368808652b490c499fcccfb83804a0c` |
| research-topic / effective-date | Plain | `44f7ec62933df5761762529130947e651e4467ef60a6889ed9a4f4565d822933` |
| research-topic / ferry-target | Plain | `ae7aff365a2b02890f02925a0e5e83865a352b63bdab60aa7087c60f2e0dd71f` |
| research-topic / ferry-target | Rules | `6bf740eb9691d3ba92fdca085cd60f01bb4f7aa8b7549b0f4c80d9f6f7390cf2` |
| research-topic / ferry-target | Rules + skill | `12d916355dfcb7a0448235cfad779491d6fa900b9826eea6a3553817cf1376f8` |
| research-topic / team-cost-audit | Rules + skill | `be4fbdd76fdf889ca7f8618e857ce363208c4bd2016e51cb81578e34e726fbc3` |
| research-topic / team-cost-audit | Rules | `ab03b20cfdc198fbe76700287a8b63e69bbd1c65a6fc51b413c2c8307827e1e9` |
| research-topic / team-cost-audit | Plain | `d61737491658d6155140d58f92300baa68b0423b16f847bb529573a2c05121e3` |
| rules / architecture | Plain | `b19e18c452c1f0a1f07100fc10aaa2f7bda81247b9daac1652ed9af330e80dcd` |
| rules / architecture | Rules | `a90a79b92cec91610962f4f787ef0769629276d74e486769754ed6887f4ab5ad` |
| rules / booking-verification | Rules | `d278933b8f4d5b02fc0421fa5a145ff4a098efe3b5ae3b254b77a2c531b12e3f` |
| rules / booking-verification | Plain | `d7a68443666f1c437a9000c9c06388d0ab266e6995b33031de6612375a1347de` |
| rules / collection-recovery | Plain | `d9f1577e5da959a60f70bf8a00bc3f1705fb696268c51dfc649e4efdec2011e7` |
| rules / collection-recovery | Rules | `a41cf81bfa1be882af99c49e80c57e66c876bd4e2bfd324e9a920fb64fec99bb` |
| rules / review-scope | Rules | `e7602517a174c907c7b2ab174d9e090055fcc7170bbe7a818c7f1e2d9fab338e` |
| rules / review-scope | Plain | `97c7ef1ed760a99cf2e3920c87cfc57390015f7615baea94c7f4fd9f5a4f42c8` |

</details>

<!-- evaluation-history [{"id":"4b723ca27f574d7d9ce9344725c35c7d","utc":"2026-12-13T11:37:35+00:00","revision":"9ef70aa63304841e2fb778cc43f20cf319955fdd","protocol":"a8a541924387d251e6598101e0417e50c67d6b567e62a6e111d87fa855d41742","scores":{"define-task":100,"research-topic":100,"rules":100}},{"id":"5c6c30f3e27a4b42ade9dc2323176e2e","utc":"2026-12-13T12:08:04+00:00","revision":"1a1a33ed47aff837ee929e0251a06e83dd022eb1","protocol":"4c54bf468457d770c9e53ce149a1e9767d7cbbedd431adb81b7f9aeb61149c14","scores":{"define-task":100,"research-topic":97.5,"rules":100}},{"id":"2255d257c53e43ae8033450ab0a5a878","utc":"2026-12-13T12:49:04+00:00","revision":"49ef13ca0cf5597669fe67aa4a6297d8fc19187d","protocol":"a6c5fd3e8c5907c9a2f402153c0a70468072b06dfe14a7352abf53298f24d3af","scores":{"define-task":100,"implement-change":100,"research-topic":97.5,"rules":100}}] -->
