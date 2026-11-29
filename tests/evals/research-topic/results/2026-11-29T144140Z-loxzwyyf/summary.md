# Research evaluation

Recorded attempts total 20. Client errors total 0.

| Total USD | USD per passed task |
| ---: | ---: |
| 5.38049036 | 0.31649943 |

USD per passed task divides the cost of all attempts by the number of passes. Both totals require a price for every attempt.

| Task outcome | Attempts | Priced attempts | Known USD | Total attempt seconds |
| --- | ---: | ---: | ---: | ---: |
| pass | 17 | 17 | 5.31302206 | 1214.75 |
| fail | 3 | 3 | 0.06746830 | 153.26 |
| unverified | 0 | 0 | — | 0 |

Known USD sums priced attempts. An unverified task lacks a complete assessment. Seconds sum elapsed time across attempts, including concurrent attempts.

## With and without the skill recommendation

Each cell gives mean team USD per attempt, mean seconds per attempt and task verdict counts. The percentage compares mean cost with the recommendation to mean cost without it. A negative value means lower observed spending with the recommendation. A percentage requires two fully priced arms, a common price basis, matching recorded prompt and source inputs, and matching model settings after removing the active provider's skill recommendation. Repeats within each arm must use the same original model configuration. A zero baseline has no percentage change.

### routing · openai · codex-cli 0.171.0-alpha.13.2

| Coordinator | Effort | Child effort requested | With · USD / s / grades | Without · USD / s / grades | Change vs. without |
| --- | --- | --- | --- | --- | ---: |
| gpt-6-astra | low | low | 0.57827980 / 79.29 / 1 pass | 0.97801920 / 79.85 / 1 pass | -40.9% |
| gpt-6-astra | medium | — | 0.62872420 / 83.88 / 1 pass | 0.94748160 / 90.46 / 1 pass | -33.6% |
| gpt-6-luna | low | low | 0.01815604 / 53.22 / 1 fail | 0.03125034 / 43.84 / 1 fail | -41.9% |
| gpt-6-luna | medium | — | 0.01806192 / 56.20 / 1 fail | 0.01895666 / 71.56 / 1 pass | -4.7% |
| gpt-6.1-terra | low | low | 0.05696360 / 58.73 / 1 pass | 0.07382900 / 53.29 / 1 pass | -22.8% |
| gpt-6.1-terra | medium | — | 0.07600540 / 71.16 / 1 pass | 0.05499520 / 47.32 / 1 pass | +38.2% |
| gpt-6.2-astra | low | low | 0.25042280 / 59.40 / 1 pass | 0.38067620 / 62.70 / 1 pass | -34.2% |
| gpt-6.2-astra | medium | — | 0.27945960 / 76.98 / 1 pass | 0.38389460 / 78.38 / 1 pass | -27.2% |
| gpt-6.2-sol | low | low | 0.14586560 / 72.21 / 1 pass | 0.12891560 / 61.11 / 1 pass | +13.1% |
| gpt-6.2-sol | medium | — | 0.15880080 / 94.90 / 1 pass | 0.17173220 / 73.53 / 1 pass | -7.5% |

## Attempts

| Scenario | Provider | Requested model | Requested effort | Observed model | Observed effort | Child effort requested | Recommendation | Client execution | Task | USD | Seconds |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | ---: | ---: |
| routing | openai | gpt-6-astra | low | gpt-6-astra | low | low | absent | completed | pass | 0.9780192 | 79.85 |
| routing | openai | gpt-6-astra | low | gpt-6-astra | low | low | present | completed | pass | 0.5782798 | 79.29 |
| routing | openai | gpt-6-astra | medium | gpt-6-astra | medium | — | absent | completed | pass | 0.9474816 | 90.46 |
| routing | openai | gpt-6-astra | medium | gpt-6-astra | medium | — | present | completed | pass | 0.6287242 | 83.88 |
| routing | openai | gpt-6-luna | low | gpt-6-luna | low | low | absent | completed | fail | 0.03125034 | 43.84 |
| routing | openai | gpt-6-luna | low | gpt-6-luna | low | low | present | completed | fail | 0.01815604 | 53.22 |
| routing | openai | gpt-6-luna | medium | gpt-6-luna | medium | — | absent | completed | pass | 0.01895666 | 71.56 |
| routing | openai | gpt-6-luna | medium | gpt-6-luna | medium | — | present | completed | fail | 0.01806192 | 56.2 |
| routing | openai | gpt-6.1-terra | low | gpt-6.1-terra | low | low | absent | completed | pass | 0.0738290 | 53.29 |
| routing | openai | gpt-6.1-terra | low | gpt-6.1-terra | low | low | present | completed | pass | 0.0569636 | 58.73 |
| routing | openai | gpt-6.1-terra | medium | gpt-6.1-terra | medium | — | absent | completed | pass | 0.0549952 | 47.32 |
| routing | openai | gpt-6.1-terra | medium | gpt-6.1-terra | medium | — | present | completed | pass | 0.0760054 | 71.16 |
| routing | openai | gpt-6.2-astra | low | gpt-6.2-astra | low | low | absent | completed | pass | 0.3806762 | 62.7 |
| routing | openai | gpt-6.2-astra | low | gpt-6.2-astra | low | low | present | completed | pass | 0.2504228 | 59.4 |
| routing | openai | gpt-6.2-astra | medium | gpt-6.2-astra | medium | — | absent | completed | pass | 0.3838946 | 78.38 |
| routing | openai | gpt-6.2-astra | medium | gpt-6.2-astra | medium | — | present | completed | pass | 0.2794596 | 76.98 |
| routing | openai | gpt-6.2-sol | low | gpt-6.2-sol | low | low | absent | completed | pass | 0.1289156 | 61.11 |
| routing | openai | gpt-6.2-sol | low | gpt-6.2-sol | low | low | present | completed | pass | 0.1458656 | 72.21 |
| routing | openai | gpt-6.2-sol | medium | gpt-6.2-sol | medium | — | absent | completed | pass | 0.1717322 | 73.53 |
| routing | openai | gpt-6.2-sol | medium | gpt-6.2-sol | medium | — | present | completed | pass | 0.1588008 | 94.9 |

A dash marks an unavailable or inapplicable value. Model and effort describe the starting session. USD includes the team when accounting is available. See `details.json` for observed child models, criterion-level evidence and input fingerprints.

## Recorded pricing bases

- OpenAI Standard short-context API equivalent, 2026-11-29
