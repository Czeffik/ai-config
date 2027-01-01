# Skill evaluation results

A dash marks unavailable evidence. The [full report](latest.json) includes all conditions, source IDs, evidence coverage and usage. Coverage shows checks reviewed over total. See the [evaluation guide](../../documentation/evaluations.md) for methods.

[Latest Wallet workflow comparison](readme.md).

## Implementation team experiments

Java and Shuttle implementation team trials use separate grading and acceptance evidence.

### implement-change/java

| Team | Condition | Observed model / effort | Result | Acceptance | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A-medium | release | coordinator: gpt-6.3-astra / medium | fail | Declined | — | 6/9 | 0.5512816 | — | — | — | — | — |
| B-medium | release | coordinator: gpt-6.3-astra / medium | fail | Declined | — | 6/9 | 0.8172 | — | — | — | — | — |
| C-medium | release | coordinator: gpt-6.3-astra / medium<br>implementer: gpt-6-luna / medium<br>reviewer: gpt-6.1-terra / medium | fail | Declined | — | 8/9 | 1.73452054 | — | — | — | — | — |
| D-medium | release | coordinator: gpt-6.3-astra / medium<br>implementer: gpt-6-luna / medium<br>reviewer: gpt-6.2-sol / medium | fail | Declined | — | 8/9 | 2.24873822 | — | +0.51421768 | — | — | — |

All four submissions passed the automated gates and failed the complete release rubric. Solo runs cost $0.55 and $0.82, and delegated runs cost $1.73 and $2.25. With zero accepted releases, the trial cannot establish a team winner.

## Decision probes

Deliver-task decision probes measure individual assistant decisions.

813 passing and 195 failing decisions across all conditions. 0 observations have partial or unverified evidence.

Control observations are included in [the full report](latest.json).

<details>
<summary>define-task/integration-order</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | fail | 1 | 4/4 | 0.00126024 | 70 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | pass | 0 | 4/4 | 0.00131480 | 100 | +0.00005456 | +30 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 4/4 | 0.00199354 | 100 | +0.00067874 | +0 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 4/4 | 0.01298540 | 100 | +0.01099186 | +0 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 4/4 | 0.00767820 | 100 | −0.00530720 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 4/4 | 0.01454220 | 100 | +0.00686400 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 4/4 | 0.03976680 | 100 | +0.02522460 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 4/4 | 0.04021960 | 100 | +0.00045280 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 4/4 | 0.11333600 | 100 | +0.07311640 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 4/4 | 0.22399200 | 100 | +0.11065600 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 4/4 | 0.13857920 | 100 | −0.08541280 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 4/4 | 0.15262880 | 100 | +0.01404960 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>define-task/parallel-branches</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | fail | 2 | 10/10 | 0.00292900 | 45 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | fail | 5 | 10/10 | 0.00176066 | 0 | −0.00116834 | −45 | — | — |
| lightweight:high | gpt-6-luna / high | fail | 2 | 10/10 | 0.00200938 | 70 | +0.00024872 | +70 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 10/10 | 0.01542620 | 100 | +0.01341682 | +30 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 10/10 | 0.01259300 | 100 | −0.00283320 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 10/10 | 0.01484460 | 100 | +0.00225160 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 10/10 | 0.03111080 | 100 | +0.01626620 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 10/10 | 0.04660120 | 100 | +0.01549040 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 10/10 | 0.04554880 | 100 | −0.00105240 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 10/10 | 0.11728320 | 100 | +0.07173440 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 10/10 | 0.18534080 | 100 | +0.06805760 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 10/10 | 0.13327360 | 100 | −0.05206720 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>define-task/pending-experiment</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | fail | 1 | 9/9 | 0.00188638 | 70 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | fail | 1 | 9/9 | 0.00133544 | 80 | −0.00055094 | +10 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 9/9 | 0.00380652 | 100 | +0.00247108 | +20 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 9/9 | 0.01368180 | 100 | +0.00987528 | +0 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 9/9 | 0.01417040 | 100 | +0.00048860 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 9/9 | 0.01492340 | 100 | +0.00075300 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 9/9 | 0.06300120 | 100 | +0.04807780 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 9/9 | 0.03141880 | 100 | −0.03158240 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 9/9 | 0.03183280 | 100 | +0.00041400 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 9/9 | 0.14168480 | 100 | +0.10985200 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 9/9 | 0.09620320 | 100 | −0.04548160 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 9/9 | 0.16871680 | 100 | +0.07251360 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>define-task/refinement</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | pass | 0 | 5/5 | 0.00237268 | 90 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | pass | 0 | 5/5 | 0.00126726 | 100 | −0.00110542 | +10 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 5/5 | 0.00387588 | 100 | +0.00260862 | +0 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 5/5 | 0.00936300 | 100 | +0.00548712 | +0 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 5/5 | 0.01027780 | 100 | +0.00091480 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 5/5 | 0.01379700 | 100 | +0.00351920 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 5/5 | 0.03560080 | 100 | +0.02180380 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 5/5 | 0.02900080 | 100 | −0.00660000 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 5/5 | 0.02793440 | 100 | −0.00106640 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 5/5 | 0.13328800 | 100 | +0.10535360 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 5/5 | 0.08884800 | 100 | −0.04444000 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 5/5 | 0.10259360 | 100 | +0.01374560 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>deliver-task/plan-approval</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | fail | 1 | 6/6 | 0.00112608 | 80 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | pass | 0 | 6/6 | 0.00159898 | 100 | +0.00047290 | +20 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 6/6 | 0.00288292 | 100 | +0.00128394 | +0 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 6/6 | 0.00903600 | 100 | +0.00615308 | +0 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 6/6 | 0.00955900 | 100 | +0.00052300 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 6/6 | 0.01103900 | 100 | +0.00148000 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 6/6 | 0.06940480 | 100 | +0.05836580 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 6/6 | 0.08493000 | 100 | +0.01552520 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 6/6 | 0.04270360 | 100 | −0.04222640 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 6/6 | 0.05741120 | 100 | +0.01470760 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 6/6 | 0.07380000 | 100 | +0.01638880 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 6/6 | 0.15196000 | 100 | +0.07816000 | +0 | — | — |

Luna medium earned 100 at about $0.0016 on the instructed approval probe. The cheapest setting missed a critical check. Each setting ran once, so repeat the probe before generalizing to live approval decisions.

</details>

<details>
<summary>deliver-task/review-recovery</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | fail | 2 | 6/6 | 0.00224358 | 70 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | fail | 2 | 6/6 | 0.00132032 | 70 | −0.00092326 | +0 | — | — |
| lightweight:high | gpt-6-luna / high | fail | 2 | 6/6 | 0.00192510 | 70 | +0.00060478 | +0 | — | — |
| standard:low | gpt-6.1-terra / low | fail | 1 | 6/6 | 0.00891260 | 85 | +0.00698750 | +15 | — | — |
| standard:medium | gpt-6.1-terra / medium | fail | 1 | 6/6 | 0.00922320 | 85 | +0.00031060 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | fail | 1 | 6/6 | 0.00918160 | 85 | −0.00004160 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | fail | 1 | 6/6 | 0.03611920 | 85 | +0.02693760 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 6/6 | 0.07043440 | 100 | +0.03431520 | +15 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 6/6 | 0.04264320 | 100 | −0.02779120 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 6/6 | 0.12171840 | 100 | +0.07907520 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 6/6 | 0.06970880 | 100 | −0.05200960 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 6/6 | 0.08672000 | 100 | +0.01701120 | +0 | — | — |

Sol high earned 100 at about $0.043, the lowest observed cost among passing settings. Terra missed a critical check at every effort. The single observations identify settings to retest on recovery prompts. Live coordination remains unmeasured.

</details>

<details>
<summary>design-test-cases/library-loans</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | fail | 3 | 8/8 | 0.00101972 | 35 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | pass | 0 | 8/8 | 0.00150072 | 100 | +0.00048100 | +65 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 8/8 | 0.00298792 | 100 | +0.00148720 | +0 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 8/8 | 0.01136900 | 100 | +0.00838108 | +0 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 8/8 | 0.00895900 | 100 | −0.00241000 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 8/8 | 0.00852060 | 100 | −0.00043840 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 8/8 | 0.06190640 | 100 | +0.05338580 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 8/8 | 0.02534280 | 100 | −0.03656360 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 8/8 | 0.04281800 | 100 | +0.01747520 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 8/8 | 0.07636640 | 100 | +0.03354840 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 8/8 | 0.09780960 | 100 | +0.02144320 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 8/8 | 0.11090880 | 100 | +0.01309920 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>design-test-cases/parcel-weight</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | fail | 1 | 6/6 | 0.00205800 | 80 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | pass | 0 | 6/6 | 0.00141242 | 100 | −0.00064558 | +20 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 6/6 | 0.00295044 | 100 | +0.00153802 | +0 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 6/6 | 0.00789660 | 100 | +0.00494616 | +0 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 6/6 | 0.00846600 | 100 | +0.00056940 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 6/6 | 0.00865040 | 100 | +0.00018440 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 6/6 | 0.01714320 | 100 | +0.00849280 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 6/6 | 0.02892160 | 100 | +0.01177840 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 6/6 | 0.01828360 | 100 | −0.01063800 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 6/6 | 0.12103840 | 100 | +0.10275480 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 6/6 | 0.06591200 | 100 | −0.05512640 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 6/6 | 0.12755040 | 100 | +0.06163840 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>explore-architecture/feed-recovery</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | fail | 3 | 8/8 | 0.00126400 | 50 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | fail | 2 | 8/8 | 0.00207552 | 70 | +0.00081152 | +20 | — | — |
| lightweight:high | gpt-6-luna / high | fail | 1 | 8/8 | 0.00286726 | 90 | +0.00079174 | +20 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 8/8 | 0.01289120 | 100 | +0.01002394 | +10 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 8/8 | 0.01103720 | 100 | −0.00185400 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 8/8 | 0.01384440 | 100 | +0.00280720 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 8/8 | 0.04518960 | 100 | +0.03134520 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 8/8 | 0.06192400 | 100 | +0.01673440 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 8/8 | 0.09708840 | 100 | +0.03516440 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 8/8 | 0.08816320 | 100 | −0.00892520 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 8/8 | 0.10768800 | 100 | +0.01952480 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 8/8 | 0.11013280 | 100 | +0.00244480 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>explore-architecture/preview-labels</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | pass | 0 | 5/5 | 0.00128008 | 80 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | pass | 0 | 5/5 | 0.00108326 | 80 | −0.00019682 | +0 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 5/5 | 0.00210720 | 100 | +0.00102394 | +20 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 5/5 | 0.01064980 | 100 | +0.00854260 | +0 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 5/5 | 0.01032540 | 100 | −0.00032440 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 5/5 | 0.01139220 | 100 | +0.00106680 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 5/5 | 0.04037600 | 100 | +0.02898380 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 5/5 | 0.06727120 | 100 | +0.02689520 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 5/5 | 0.02626840 | 100 | −0.04100280 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 5/5 | 0.07501280 | 100 | +0.04874440 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 5/5 | 0.08767840 | 100 | +0.01266560 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 5/5 | 0.09621280 | 100 | +0.00853440 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>implement-change/client-slice</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | fail | 1 | 5/5 | 0.00220660 | 65 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | pass | 0 | 5/5 | 0.00123520 | 100 | −0.00097140 | +35 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 5/5 | 0.00141674 | 100 | +0.00018154 | +0 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 5/5 | 0.00933820 | 100 | +0.00792146 | +0 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 5/5 | 0.01526780 | 100 | +0.00592960 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 5/5 | 0.01162880 | 100 | −0.00363900 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 5/5 | 0.04882680 | 100 | +0.03719800 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 5/5 | 0.03171600 | 100 | −0.01711080 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 5/5 | 0.05237840 | 100 | +0.02066240 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 5/5 | 0.11847520 | 100 | +0.06609680 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 5/5 | 0.10700160 | 100 | −0.01147360 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 5/5 | 0.12313120 | 100 | +0.01612960 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>implement-change/dispatch-labels</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | pass | 0 | 8/8 | 0.00282306 | 85 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | pass | 0 | 8/8 | 0.00154282 | 85 | −0.00128024 | +0 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 8/8 | 0.00265094 | 100 | +0.00110812 | +15 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 8/8 | 0.01443820 | 100 | +0.01178726 | +0 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 8/8 | 0.01650040 | 100 | +0.00206220 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 8/8 | 0.01134300 | 100 | −0.00515740 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 8/8 | 0.04137320 | 100 | +0.03003020 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 8/8 | 0.04780000 | 100 | +0.00642680 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 8/8 | 0.02009080 | 100 | −0.02770920 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 8/8 | 0.12606720 | 100 | +0.10597640 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 8/8 | 0.06715200 | 100 | −0.05891520 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 8/8 | 0.13990240 | 100 | +0.07275040 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>implement-change/parallel-handoff</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | pass | 0 | 7/7 | 0.00159650 | 85 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | pass | 0 | 7/7 | 0.00118782 | 100 | −0.00040868 | +15 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 7/7 | 0.00177406 | 100 | +0.00058624 | +0 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 7/7 | 0.01018880 | 100 | +0.00841474 | +0 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 7/7 | 0.00914840 | 100 | −0.00104040 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 7/7 | 0.01220980 | 100 | +0.00306140 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 7/7 | 0.03430240 | 100 | +0.02209260 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 7/7 | 0.01986960 | 100 | −0.01443280 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 7/7 | 0.02283920 | 100 | +0.00296960 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 7/7 | 0.12220960 | 100 | +0.09937040 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 7/7 | 0.06832000 | 100 | −0.05388960 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 7/7 | 0.08736320 | 100 | +0.01904320 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>implement-change/revised-commit</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | fail | 5 | 7/7 | 0.00090138 | 0 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | pass | 0 | 7/7 | 0.00135052 | 100 | +0.00044914 | +100 | — | — |
| lightweight:high | gpt-6-luna / high | fail | 1 | 7/7 | 0.00219422 | 85 | +0.00084370 | −15 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 7/7 | 0.00883120 | 100 | +0.00663698 | +15 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 7/7 | 0.01586260 | 100 | +0.00703140 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 7/7 | 0.00918940 | 100 | −0.00667320 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 7/7 | 0.06894880 | 100 | +0.05975940 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 7/7 | 0.05564520 | 100 | −0.01330360 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 7/7 | 0.03406560 | 100 | −0.02157960 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 7/7 | 0.08594880 | 100 | +0.05188320 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 7/7 | 0.11075840 | 100 | +0.02480960 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 7/7 | 0.12917440 | 100 | +0.01841600 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>implement-change/stock-port</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | fail | 1 | 5/5 | 0.00148716 | 70 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | pass | 0 | 5/5 | 0.00167570 | 100 | +0.00018854 | +30 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 5/5 | 0.00221548 | 100 | +0.00053978 | +0 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 5/5 | 0.00924720 | 100 | +0.00703172 | +0 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 5/5 | 0.00961160 | 100 | +0.00036440 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 5/5 | 0.01217500 | 100 | +0.00256340 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 5/5 | 0.02109280 | 100 | +0.00891780 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 5/5 | 0.05114320 | 100 | +0.03005040 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 5/5 | 0.03248840 | 100 | −0.01865480 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 5/5 | 0.14119520 | 100 | +0.10870680 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 5/5 | 0.09299360 | 100 | −0.04820160 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 5/5 | 0.11913280 | 100 | +0.02613920 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>implement-change/workshop-credits</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | fail | 3 | 8/8 | 0.00092164 | 30 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | fail | 1 | 8/8 | 0.00201280 | 60 | +0.00109116 | +30 | — | — |
| lightweight:high | gpt-6-luna / high | fail | 1 | 8/8 | 0.00342790 | 60 | +0.00141510 | +0 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 8/8 | 0.01532180 | 85 | +0.01189390 | +25 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 8/8 | 0.01643280 | 100 | +0.00111100 | +15 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 8/8 | 0.01591060 | 100 | −0.00052220 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 8/8 | 0.02423200 | 100 | +0.00832140 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 8/8 | 0.07383040 | 100 | +0.04959840 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 8/8 | 0.04567000 | 100 | −0.02816040 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 8/8 | 0.11105120 | 100 | +0.06538120 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 8/8 | 0.12575360 | 100 | +0.01470240 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 8/8 | 0.27485120 | 100 | +0.14909760 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>research-topic/editions</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | pass | 0 | 6/6 | 0.00106724 | 100 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | pass | 0 | 6/6 | 0.00116020 | 100 | +0.00009296 | +0 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 6/6 | 0.00104074 | 100 | −0.00011946 | +0 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 6/6 | 0.00670220 | 100 | +0.00566146 | +0 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 6/6 | 0.00668820 | 100 | −0.00001400 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 6/6 | 0.00899440 | 100 | +0.00230620 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 6/6 | 0.03741840 | 100 | +0.02842400 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 6/6 | 0.03150360 | 100 | −0.00591480 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 6/6 | 0.03756640 | 100 | +0.00606280 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 6/6 | 0.04765120 | 100 | +0.01008480 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 6/6 | 0.10516800 | 100 | +0.05751680 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 6/6 | 0.05632480 | 100 | −0.04884320 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>research-topic/effective-date</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | pass | 0 | 6/6 | 0.00126292 | 100 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | pass | 0 | 6/6 | 0.00102962 | 100 | −0.00023330 | +0 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 6/6 | 0.00160252 | 100 | +0.00057290 | +0 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 6/6 | 0.00779960 | 90 | +0.00619708 | −10 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 6/6 | 0.00767860 | 100 | −0.00012100 | +10 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 6/6 | 0.00845460 | 100 | +0.00077600 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 6/6 | 0.01633560 | 90 | +0.00788100 | −10 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 6/6 | 0.05888360 | 90 | +0.04254800 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 6/6 | 0.03784640 | 100 | −0.02103720 | +10 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 6/6 | 0.04840640 | 100 | +0.01056000 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 6/6 | 0.10400480 | 100 | +0.05559840 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 6/6 | 0.11102240 | 100 | +0.00701760 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>research-topic/ferry-target</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | fail | 1 | 8/8 | 0.00133538 | 75 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | fail | 1 | 8/8 | 0.00124352 | 75 | −0.00009186 | +0 | — | — |
| lightweight:high | gpt-6-luna / high | fail | 1 | 8/8 | 0.00155500 | 85 | +0.00031148 | +10 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 8/8 | 0.00777060 | 100 | +0.00621560 | +15 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 8/8 | 0.00874140 | 100 | +0.00097080 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 8/8 | 0.00789100 | 100 | −0.00085040 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 8/8 | 0.03963400 | 100 | +0.03174300 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 8/8 | 0.02053720 | 100 | −0.01909680 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 8/8 | 0.01768120 | 100 | −0.00285600 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 8/8 | 0.11189920 | 100 | +0.09421800 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 8/8 | 0.11143840 | 100 | −0.00046080 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 8/8 | 0.06256320 | 100 | −0.04887520 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>research-topic/team-cost-audit</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | fail | 1 | 9/9 | 0.00148782 | 70 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | pass | 0 | 9/9 | 0.00143338 | 100 | −0.00005444 | +30 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 9/9 | 0.00198572 | 100 | +0.00055234 | +0 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 9/9 | 0.01409820 | 100 | +0.01211248 | +0 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 9/9 | 0.01050060 | 100 | −0.00359760 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 9/9 | 0.01099420 | 100 | +0.00049360 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 9/9 | 0.01722120 | 100 | +0.00622700 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 9/9 | 0.02513480 | 100 | +0.00791360 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 9/9 | 0.03918840 | 100 | +0.01405360 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 9/9 | 0.06575200 | 100 | +0.02656360 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 9/9 | 0.07091680 | 100 | +0.00516480 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 9/9 | 0.07537760 | 100 | +0.00446080 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>review-change/blocked-days</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | fail | 1 | 6/6 | 0.00107508 | 60 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | pass | 0 | 6/6 | 0.00131440 | 100 | +0.00023932 | +40 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 6/6 | 0.00144138 | 100 | +0.00012698 | +0 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 6/6 | 0.00786540 | 100 | +0.00642402 | +0 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 6/6 | 0.01243820 | 100 | +0.00457280 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 6/6 | 0.01161640 | 100 | −0.00082180 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 6/6 | 0.02155080 | 100 | +0.00993440 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 6/6 | 0.03582520 | 100 | +0.01427440 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 6/6 | 0.03839480 | 100 | +0.00256960 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 6/6 | 0.14145600 | 100 | +0.10306120 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 6/6 | 0.18101440 | 100 | +0.03955840 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 6/6 | 0.12062560 | 100 | −0.06038880 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>review-change/export-cursor</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | fail | 3 | 7/7 | 0.00120962 | 40 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | pass | 0 | 7/7 | 0.00155242 | 100 | +0.00034280 | +60 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 7/7 | 0.00177682 | 100 | +0.00022440 | +0 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 7/7 | 0.00813040 | 100 | +0.00635358 | +0 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 7/7 | 0.00862500 | 100 | +0.00049460 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 7/7 | 0.01360180 | 100 | +0.00497680 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 7/7 | 0.04895320 | 100 | +0.03535140 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 7/7 | 0.03285520 | 100 | −0.01609800 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 7/7 | — | 100 | — | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 7/7 | 0.08475680 | 100 | — | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 7/7 | 0.09324320 | 100 | +0.00848640 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 7/7 | 0.13083200 | 100 | +0.03758880 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>rules/architecture</summary>

Condition `rules`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | pass | 0 | 5/5 | 0.00096318 | 100 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | pass | 0 | 5/5 | 0.00116872 | 100 | +0.00020554 | +0 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 5/5 | 0.00272938 | 100 | +0.00156066 | +0 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 5/5 | 0.00703600 | 100 | +0.00430662 | +0 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 5/5 | 0.00792740 | 100 | +0.00089140 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 5/5 | 0.00872180 | 100 | +0.00079440 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 5/5 | 0.01638520 | 100 | +0.00766340 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 5/5 | 0.02210320 | 100 | +0.00571800 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 5/5 | 0.05558120 | 100 | +0.03347800 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 5/5 | 0.06191200 | 100 | +0.00633080 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 5/5 | 0.06549760 | 100 | +0.00358560 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 5/5 | 0.09324960 | 100 | +0.02775200 | +0 | — | — |

All twelve settings earned 100 with the rules available. Luna low cost about $0.001 and was the cheapest setting observed for this structured decision. Each setting ran once.

</details>

<details>
<summary>rules/booking-verification</summary>

Condition `rules`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | fail | 1 | 9/9 | 0.00098266 | 90 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | pass | 0 | 9/9 | 0.00144452 | 100 | +0.00046186 | +10 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 9/9 | 0.00239144 | 100 | +0.00094692 | +0 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 9/9 | 0.01109240 | 100 | +0.00870096 | +0 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 9/9 | 0.01644980 | 100 | +0.00535740 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 9/9 | 0.02071000 | 100 | +0.00426020 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 9/9 | 0.02055400 | 100 | −0.00015600 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 9/9 | 0.04116800 | 100 | +0.02061400 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 9/9 | 0.03925960 | 100 | −0.00190840 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 9/9 | 0.13677600 | 100 | +0.09751640 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 9/9 | 0.10224640 | 100 | −0.03452960 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 9/9 | 0.10305920 | 100 | +0.00081280 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>rules/collection-recovery</summary>

Condition `rules`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | fail | 5 | 9/9 | 0.00108322 | 0 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | fail | 5 | 9/9 | 0.00113736 | 0 | +0.00005414 | +0 | — | — |
| lightweight:high | gpt-6-luna / high | fail | 5 | 9/9 | 0.00283150 | 0 | +0.00169414 | +0 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 9/9 | 0.02094560 | 100 | +0.01811410 | +100 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 9/9 | 0.01963020 | 100 | −0.00131540 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 9/9 | 0.01424020 | 100 | −0.00539000 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 9/9 | 0.05256360 | 100 | +0.03832340 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 9/9 | 0.06119360 | 100 | +0.00863000 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 9/9 | 0.04756760 | 100 | −0.01362600 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 9/9 | 0.13675200 | 100 | +0.08918440 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 9/9 | 0.08864160 | 100 | −0.04811040 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 9/9 | 0.17441120 | 100 | +0.08576960 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>rules/documentation-handoff</summary>

Condition `rules`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | fail | 3 | 8/8 | 0.00103396 | 50 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | fail | 1 | 8/8 | 0.00094508 | 80 | −0.00008888 | +30 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 8/8 | 0.00243294 | 100 | +0.00148786 | +20 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 8/8 | 0.00932420 | 100 | +0.00689126 | +0 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 8/8 | 0.01971040 | 100 | +0.01038620 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 8/8 | 0.01434740 | 100 | −0.00536300 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 8/8 | 0.05352120 | 100 | +0.03917380 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 8/8 | 0.04648320 | 100 | −0.00703800 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 8/8 | — | 100 | — | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 8/8 | 0.12537600 | 100 | — | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 8/8 | 0.07217120 | 100 | −0.05320480 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 8/8 | 0.10414560 | 100 | +0.03197440 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>rules/requirements</summary>

Condition `rules`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | pass | 0 | 7/7 | 0.00228488 | 100 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | pass | 0 | 7/7 | 0.00125256 | 100 | −0.00103232 | +0 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 7/7 | 0.00145792 | 100 | +0.00020536 | +0 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 7/7 | 0.01302900 | 100 | +0.01157108 | +0 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 7/7 | 0.01217900 | 100 | −0.00085000 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 7/7 | 0.01887800 | 100 | +0.00669900 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 7/7 | 0.06520640 | 100 | +0.04632840 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 7/7 | 0.02047200 | 100 | −0.04473440 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 7/7 | 0.06690040 | 100 | +0.04642840 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 7/7 | 0.11428320 | 100 | +0.04738280 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 7/7 | 0.06746240 | 100 | −0.04682080 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 7/7 | 0.07234720 | 100 | +0.00488480 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>rules/review-scope</summary>

Condition `rules`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | pass | 0 | 5/5 | 0.00113310 | 100 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | pass | 0 | 5/5 | 0.00205878 | 100 | +0.00092568 | +0 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 5/5 | 0.00123632 | 100 | −0.00082246 | +0 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 5/5 | 0.00839320 | 100 | +0.00715688 | +0 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 5/5 | 0.00950580 | 100 | +0.00111260 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 5/5 | 0.00968840 | 100 | +0.00018260 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 5/5 | 0.08171160 | 100 | +0.07202320 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 5/5 | 0.01839320 | 100 | −0.06331840 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 5/5 | 0.02576920 | 100 | +0.00737600 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 5/5 | 0.05353120 | 100 | +0.02776200 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 5/5 | 0.07934880 | 100 | +0.02581760 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 5/5 | 0.06678080 | 100 | −0.01256800 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>verify-change/export-batch</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | fail | 3 | 8/8 | 0.00159256 | 30 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | fail | 1 | 8/8 | 0.00120530 | 90 | −0.00038726 | +60 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 8/8 | 0.00336412 | 100 | +0.00215882 | +10 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 8/8 | 0.01001400 | 100 | +0.00664988 | +0 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 8/8 | 0.01042100 | 100 | +0.00040700 | +0 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 8/8 | 0.01037200 | 100 | −0.00004900 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 8/8 | 0.04609960 | 100 | +0.03572760 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 8/8 | 0.04127880 | 100 | −0.00482080 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 8/8 | 0.06032600 | 100 | +0.01904720 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 8/8 | 0.13546560 | 100 | +0.07513960 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 8/8 | 0.09407040 | 100 | −0.04139520 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 8/8 | 0.11114560 | 100 | +0.01707520 | +0 | — | — |

Advice pending.

</details>

<details>
<summary>verify-change/filter-run</summary>

Condition `skill`

| Team | Observed model / effort | Result | Critical failures | Coverage | Cost USD | Score / 100 | Δ team USD | Δ team points | Δ prior run USD | Δ prior run points |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lightweight:low | gpt-6-luna / low | pass | 0 | 5/5 | 0.00102308 | 85 | — | — | — | — |
| lightweight:medium | gpt-6-luna / medium | pass | 0 | 5/5 | 0.00096112 | 85 | −0.00006196 | +0 | — | — |
| lightweight:high | gpt-6-luna / high | pass | 0 | 5/5 | 0.00286780 | 85 | +0.00190668 | +0 | — | — |
| standard:low | gpt-6.1-terra / low | pass | 0 | 5/5 | 0.00705820 | 85 | +0.00419040 | +0 | — | — |
| standard:medium | gpt-6.1-terra / medium | pass | 0 | 5/5 | 0.00775460 | 100 | +0.00069640 | +15 | — | — |
| standard:high | gpt-6.1-terra / high | pass | 0 | 5/5 | 0.01109680 | 100 | +0.00334220 | +0 | — | — |
| advanced:low | gpt-6.2-sol / low | pass | 0 | 5/5 | 0.04072960 | 100 | +0.02963280 | +0 | — | — |
| advanced:medium | gpt-6.2-sol / medium | pass | 0 | 5/5 | 0.03811040 | 100 | −0.00261920 | +0 | — | — |
| advanced:high | gpt-6.2-sol / high | pass | 0 | 5/5 | 0.01938280 | 100 | −0.01872760 | +0 | — | — |
| frontier:low | gpt-6.3-astra / low | pass | 0 | 5/5 | 0.11140960 | 100 | +0.09202680 | +0 | — | — |
| frontier:medium | gpt-6.3-astra / medium | pass | 0 | 5/5 | 0.06054560 | 100 | −0.05086400 | +0 | — | — |
| frontier:high | gpt-6.3-astra / high | pass | 0 | 5/5 | 0.07765920 | 100 | +0.01711360 | +0 | — | — |

Advice pending.

</details>

## Research diagnostics

Research diagnostics are unmeasured.

Original measurement groups and coverage are recorded in [latest.json](latest.json). Historical evidence is preserved at [c67428f2065e](https://github.com/Czeffik/ai-config/tree/c67428f2065ee7e0b68213e3adec24e1abafbb84/tests/evals).
