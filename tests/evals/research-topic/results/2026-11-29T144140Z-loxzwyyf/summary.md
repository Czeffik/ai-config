# Research evaluation

Recorded attempts total 20. Client errors total 0.

| Total USD | USD per passed task |
| ---: | ---: |
| 5.38049036 | 0.31649943 |

Total USD requires a price for every attempt. USD per passed task divides this total by the number of passes and includes spending on failed and unverified attempts.

| Task outcome | Attempts | Priced attempts | Known USD | Total attempt seconds |
| --- | ---: | ---: | ---: | ---: |
| pass | 17 | 17 | 5.31302206 | 1214.75 |
| fail | 3 | 3 | 0.06746830 | 153.26 |
| unverified | 0 | 0 | — | 0 |

Known USD sums priced attempts only. An unverified task lacks a complete assessment. Elapsed time is summed per attempt, including failed attempts.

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

A dash marks an unavailable or inapplicable value. The model and effort columns describe the starting session. USD covers the team when accounting is available. See `details.json` for observed child models, criterion-level evidence and input fingerprints.

## Recorded pricing bases

- OpenAI Standard short-context API equivalent, 2026-11-29
