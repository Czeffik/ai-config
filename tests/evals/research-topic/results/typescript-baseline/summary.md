# Research evaluation

Of 42 attempts, 2 passed, 7 failed and 33 remain unverified. Client execution errors totaled 0.

Measured spend was $9.0973713 across 42 priced attempts. Summed attempt time was 2497.6 seconds.

| Criterion | Pass | Fail | Unverified |
| --- | ---: | ---: | ---: |
| findings | 26 | 1 | 15 |
| researchers | 34 | 2 | 0 |
| review | 1 | 2 | 33 |
| routing | 36 | 3 | 3 |
| selection | 3 | 1 | 0 |

### Comparison with the original independent assessment

Both grades refer to the same recorded trace, fixture and answer.

| Original assessment | Local pass | Local fail | Locally unverified |
| --- | ---: | ---: | ---: |
| pass | 0 | 0 | 17 |
| fail | 0 | 3 | 0 |

### Cost and outcome by scenario

| Case | Provider | Starting model | Effort | Recommendation | Pass | Fail | Unverified | Total USD | USD per pass | Total seconds |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| cost | openai | gpt-6-astra | medium | — | 1 | 0 | 0 | 0.787454 | 0.78745400 | 101.63 |
| cost | openai | gpt-6-luna | medium | — | 0 | 0 | 1 | 0.00993624 | — | 68.06 |
| coverage | openai | gpt-6-luna | medium | — | 0 | 1 | 0 | 0.02273176 | — | 61.29 |
| coverage | openai | gpt-6.1-terra | medium | — | 0 | 0 | 1 | 0.0716044 | — | 60.52 |
| extraction | openai | gpt-6-luna | medium | — | 0 | 0 | 1 | 0.00073836 | — | 8.99 |
| extraction | openai | gpt-6.1-terra | medium | — | 0 | 0 | 1 | 0.0067068 | — | 9.02 |
| research | openai | gpt-6-luna | medium | — | 0 | 1 | 0 | 0.0011845 | — | 11.26 |
| research | openai | gpt-6.1-terra | medium | — | 0 | 0 | 1 | 0.0545586 | — | 41.15 |
| review | openai | gpt-6-luna | medium | — | 0 | 0 | 1 | 0.00076316 | — | 9.96 |
| review | openai | gpt-6.1-terra | medium | — | 0 | 0 | 1 | 0.0074648 | — | 11.41 |
| routing | openai | gpt-6-astra | low | absent | 0 | 0 | 1 | 0.9780192 | — | 79.85 |
| routing | openai | gpt-6-astra | low | present | 0 | 0 | 1 | 0.5782798 | — | 79.29 |
| routing | openai | gpt-6-astra | medium | absent | 0 | 0 | 2 | 1.6309552 | — | 184.69 |
| routing | openai | gpt-6-astra | medium | present | 0 | 0 | 2 | 1.2319574 | — | 164.3 |
| routing | openai | gpt-6-luna | low | absent | 0 | 1 | 0 | 0.03125034 | — | 43.84 |
| routing | openai | gpt-6-luna | low | present | 0 | 1 | 0 | 0.01815604 | — | 53.22 |
| routing | openai | gpt-6-luna | medium | absent | 0 | 1 | 1 | 0.04192652 | — | 149.79 |
| routing | openai | gpt-6-luna | medium | present | 0 | 1 | 1 | 0.04831022 | — | 133.68 |
| routing | openai | gpt-6.1-terra | low | absent | 0 | 0 | 1 | 0.073829 | — | 53.29 |
| routing | openai | gpt-6.1-terra | low | present | 0 | 0 | 1 | 0.0569636 | — | 58.73 |
| routing | openai | gpt-6.1-terra | medium | absent | 0 | 0 | 2 | 0.118046 | — | 114.65 |
| routing | openai | gpt-6.1-terra | medium | present | 0 | 0 | 2 | 0.1313496 | — | 120.59 |
| routing | openai | gpt-6.2-astra | low | absent | 0 | 0 | 1 | 0.3806762 | — | 62.7 |
| routing | openai | gpt-6.2-astra | low | present | 0 | 0 | 1 | 0.2504228 | — | 59.4 |
| routing | openai | gpt-6.2-astra | medium | absent | 0 | 0 | 2 | 1.025705 | — | 151.35 |
| routing | openai | gpt-6.2-astra | medium | present | 0 | 0 | 2 | 0.6563914 | — | 150.44 |
| routing | openai | gpt-6.2-sol | low | absent | 0 | 0 | 1 | 0.1289156 | — | 61.11 |
| routing | openai | gpt-6.2-sol | low | present | 0 | 0 | 1 | 0.1458656 | — | 72.21 |
| routing | openai | gpt-6.2-sol | medium | absent | 0 | 0 | 2 | 0.3353846 | — | 147.65 |
| routing | openai | gpt-6.2-sol | medium | present | 0 | 0 | 2 | 0.2656342 | — | 162.82 |
| translation | openai | gpt-6-luna | medium | — | 0 | 1 | 0 | 0.00062056 | — | 5.55 |
| translation | openai | gpt-6.1-terra | medium | — | 1 | 0 | 0 | 0.0055698 | 0.00556980 | 5.16 |

USD per pass includes the cost of every attempt in the group. A missing total means at least one attempt was unpriced. Recorded costs and times belong to the original participant sessions. See results.json for actual role models, reasoning effort and evidence per check.
