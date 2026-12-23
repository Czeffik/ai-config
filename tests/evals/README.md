# Evaluation results

## Deliver-task workflows

Deliver-task workflow performance is unmeasured.

A dash marks unavailable evidence. The [full report](latest.json) includes all conditions, source IDs, evidence coverage and usage. Coverage shows checks reviewed over total. See the [evaluation guide](../../documentation/evaluations.md) for methods.

[Decision probes and research diagnostics](skills.md).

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

Original measurement groups and coverage are recorded in [latest.json](latest.json). Historical evidence is preserved at [c67428f2065e](https://github.com/Czeffik/ai-config/tree/c67428f2065ee7e0b68213e3adec24e1abafbb84/tests/evals).
