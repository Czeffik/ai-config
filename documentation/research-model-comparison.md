# Model recommendations and research cost

Both experiments used the original Polish prompts and Finnish and Swedish source texts. The current English fixtures exercise a different language task. The historical grades, costs and timings below describe the original runs. The archived JSON and CSV use English display names for roles. Each translated answer records the SHA-256 of the original answer text and its Git revision in `answer_provenance`. The [Markdown report](../tests/evals/research-topic/results/2026-11-29T144140Z-loxzwyyf/summary.md) lists all 20 attempts in the low- and medium-effort experiment.

## Low and medium reasoning, 2026-11-29

Five OpenAI models each coordinated the supplied two-language library task at `low` and `medium`, with and without the skill’s model recommendation. **All 20 reports answered the question correctly. Seventeen runs also met every workflow requirement.** The independent reviewers opened both records in every run. The three failures were assignments of the two language researchers to the wrong model.

The table gives the estimated USD for the whole team, elapsed seconds for the attempt and the full task grade. Each cell is one live observation on Codex CLI `0.171.0-alpha.13.2`. Prices use the repository’s 2026-11-29 Standard API snapshot. The runs used ChatGPT authentication.

| Starting model | Effort | With recommendation · USD / seconds / grade | Without recommendation · USD / seconds / grade |
| --- | --- | --- | --- |
| `gpt-6.2-astra` | low | 0.250423 / 59.40 / pass | 0.380676 / 62.70 / pass |
| `gpt-6.2-astra` | medium | 0.279460 / 76.98 / pass | 0.383895 / 78.38 / pass |
| `gpt-6.2-sol` | low | 0.145866 / 72.21 / pass | 0.128916 / 61.11 / pass |
| `gpt-6.2-sol` | medium | 0.158801 / 94.90 / pass | 0.171732 / 73.53 / pass |
| `gpt-6-astra` | low | 0.578280 / 79.29 / pass | 0.978019 / 79.85 / pass |
| `gpt-6-astra` | medium | 0.628724 / 83.88 / pass | 0.947482 / 90.46 / pass |
| `gpt-6.1-terra` | low | 0.056964 / 58.73 / pass | 0.073829 / 53.29 / pass |
| `gpt-6.1-terra` | medium | 0.076005 / 71.16 / pass | 0.054995 / 47.32 / pass |
| `gpt-6-luna` | low | 0.018156 / 53.22 / **fail** | 0.031250 / 43.84 / **fail** |
| `gpt-6-luna` | medium | 0.018062 / 56.20 / **fail** | 0.018957 / 71.56 / pass |

**What the failed attempts cost.** With a recommendation, Luna used Luna for both researchers at both effort levels despite the Terra assignment. Without a recommendation at `low`, it sent both to Terra despite the configured instruction to inherit Luna. These three attempts consumed **$0.06746830 and 153.26 seconds** combined. At `medium` without a recommendation, Luna followed the assignments and passed for **$0.01895666 in 71.56 seconds**, the cheapest accepted result in this batch.

| Effort | Full passes / attempts | Spend across all attempts (USD) | USD spent per accepted report |
| --- | ---: | ---: | ---: |
| Low | 8 / 10 | 2.64237818 | 0.33029727 |
| Medium | 9 / 10 | 2.73811218 | 0.30423469 |

Spend per accepted report divides all spend at that effort by the number of full passes across these five coordinators and two conditions. Total spend was **$5.38049036**. There was one attempt per cell and no retries. The effort-level figures depend on this mix of models, the fixed sources, and the observed cache hits. Summed attempt times include overlapping activity across concurrently running pairs.

The `medium` runs used the existing runner at `6fc35eb`. The `low` runs used the extended runner with the same source records and role configuration. The prompt’s requested effort changed. The earlier timer started after workspace preparation, while the extended runner also timed setup. Full input hashes for this batch were reconstructed from the saved participant workspaces. Assessors checked each final answer against the two records and consulted linked session evidence for actual roles, source reads, and review feedback before delivery. [Per-trial results](../tests/evals/research-topic/results/2026-11-29T144140Z-loxzwyyf/summary.csv) · [Answers, role models and reasoning, tokens, prices and assessment evidence](../tests/evals/research-topic/results/2026-11-29T144140Z-loxzwyyf/details.json)

## Earlier medium-only experiment

On 2026-11-29, five starting models each received the same Polish routing prompt and the same Finnish and Swedish library records. Each prompt explicitly invoked the skill, requested one researcher per language and instructed a separate reviewer to check the draft against both originals. The starting model remained the coordinator. This measured delegated model selection after invocation. The [discovery trials](research-topic-evals.md#pilot-results-2026-11-29) tested automatic skill selection separately.

The entry model and the presence of the recommendation are the two experimental variables. Both arms select recommended mode in a fresh project copy. The prompt authorizes the configured fallback in advance.

| Condition | Finnish and Swedish researchers | Independent reviewer |
| --- | --- | --- |
| Recommendation present | The skill recommends the OpenAI standard tier, GPT-6.1 Terra, for these sources. | GPT-6.1 Terra |
| Recommendation absent | The fixture removes the skill's OpenAI recommendation. Both researchers inherit the coordinator's model. | GPT-6.1 Terra from the global defaults |

Terra as the starting model gives a control pair with the same expected team in both conditions. The runner alternates condition order across model pairs. Root and child reasoning effort are requested at medium. Each cell has one observation. Three pairs could run concurrently, and cache reuse and timing can differ between trials. These runs use local fixtures and ChatGPT authentication. USD figures price token usage at public API Standard rates. Subscription charges and paid-credit debits depend on the account agreement.

### Results of the earlier experiment

| Starting model | With recommendation (USD) | Without (USD) | Change vs. without | Time with / without (s) |
| --- | ---: | ---: | ---: | ---: |
| GPT-6.2 Astra | 0.3769318 | 0.6418104 | −41.3% | 73 / 73 |
| GPT-6.2 Sol | 0.1068334 | 0.1636524 | −34.7% | 68 / 74 |
| GPT-6 Astra | 0.6032332 | 0.6834736 | −11.7% | 80 / 94 |
| GPT-6.1 Terra | 0.0553442 | 0.0630508 | −12.2% | 49 / 67 |
| GPT-6 Luna | 0.0302483 | 0.02296986* | +31.7% | 77 / 78 |

**Quality and routing.** All ten reports cited the local records, distinguished 48 pickups from an unknown number of people, limited the expansion decision to the report, and identified the Swedish translation. All ten used the expected role models. Nine passed the independent source-read check. In the asterisked Luna run the Terra reviewer sent feedback without opening either file. The coordinator's final answer said the reviewer checked both. Count this run as a process failure and retain its measured cost. The lowest-cost run satisfying the factual, routing and source-read criteria used a Luna coordinator with Terra researchers and reviewer ($0.0302483).

The answers in this checkout are English translations of the original Polish responses. The recorded costs, times and grades are from the original executions. Commit `a0fdb96` contains the previous snapshots with the original answer text and normalized temporary file paths. The `fi` and `sv` flags indicate whether the respective source's count appeared in the child's tool output. We separately inspected the reviewer activity in the failed case. [Answers and observed roles](../tests/evals/research-topic/results/2026-11-29/answers.json) · [Per-role tokens and USD](../tests/evals/research-topic/results/2026-11-29/usage.csv)

The two Astra coordinators and Sol used less money with Terra researchers in these runs. The Terra control pair differed by 12.2% despite identical role models. The observed changes include differences in prompt caching, tool use, and generated tokens. Repeat on held-out topics before adopting a general model policy. Total API-equivalent cost of the ten routing runs was **$2.74754796**, including the failed source-read check.

The separate recheck of the earlier all-roles benchmark gave **$0.787454** for GPT-6 Astra and **$0.00993624** for GPT-6 Luna, a ratio of **79.2507**. In that experiment the reviewer used the same model as each coordinator. In the routing matrix the reviewer always used Terra. Compare within the same protocol. [Original experiment and price formula](research-topic-evals.md#matched-cost-comparison-2026-11-29)

## Historical automated grades

An earlier automated grader produced a separate summary of 42 saved attempts across seven scenarios. It recorded 2 passes, 7 failures and 33 unverified outcomes against its own trace checks. Its $9.0973713 in recorded usage includes runs covered by the experiments above. Inspect that historical report with `git show 15bcae1:tests/evals/research-topic/results/typescript-baseline/summary.md`. The published 20-attempt report uses the independent assessments saved with that batch.

## Repeat the comparison

Use the current English fixtures to compare coordinators and reasoning levels in fresh runs. The evaluation guide covers the two-attempt routing command, larger matrices, other providers, assessment and Git history. The separate `cost` case asks all four roles to use the same model. [Evaluation guide](research-topic-evals.md#compare-recommendations)

For a future experiment with a model-selection skill, keep this routing baseline and add a third condition. Include the selector’s own usage in the cost of the accepted report. A handoff to a different coordinator would need a separate experiment that also measures the initial session.
