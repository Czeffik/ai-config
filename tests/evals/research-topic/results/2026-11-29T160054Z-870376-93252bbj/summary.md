# Research evaluation

Recorded attempts total 10. Client errors total 0.

| Total USD | USD per passed task |
| ---: | ---: |
| 2.46662856 | 0.61665714 |

USD per passed task divides the cost of all attempts by the number of passes. Both totals require a price for every attempt.

| Task outcome | Attempts | Priced attempts | Known USD | Total attempt seconds |
| --- | ---: | ---: | ---: | ---: |
| pass | 4 | 4 | 1.4143978 | 283.10 |
| fail | 5 | 5 | 0.91363716 | 246.50 |
| unverified | 1 | 1 | 0.1385936 | 61.07 |

Known USD sums priced attempts. An unverified task lacks a complete assessment. Seconds sum elapsed time across attempts, including concurrent attempts.

## With and without the skill recommendation

Each cell gives mean team USD per attempt, mean seconds per attempt and task verdict counts. The percentage compares mean cost with the recommendation to mean cost without it. A negative value means lower observed spending with the recommendation. A percentage requires two fully priced arms, a common price basis, matching recorded prompt and source inputs, and matching model settings after removing the active provider's skill recommendation. Repeats within each arm must use the same original model configuration. A zero baseline has no percentage change.

### routing · openai · codex-cli 0.171.0-alpha.13.2

| Coordinator | Effort | Child effort requested | With · USD / s / grades | Without · USD / s / grades | Change vs. without |
| --- | --- | --- | --- | --- | ---: |
| gpt-6-astra | medium | medium | 0.61383300 / 89.06 / 1 pass | 0.76119120 / 64.87 / 1 fail | -19.4% |
| gpt-6-luna | medium | medium | 0.02604682 / 48.87 / 1 fail | 0.01805254 / 45.01 / 1 fail | +44.3% |
| gpt-6.1-terra | medium | medium | 0.05544120 / 43.76 / 1 fail | 0.05290540 / 43.99 / 1 fail | +4.8% |
| gpt-6.2-astra | medium | medium | 0.25636720 / 49.55 / 1 pass | 0.42853000 / 78.58 / 1 pass | -40.2% |
| gpt-6.2-sol | medium | medium | 0.11566760 / 65.91 / 1 pass | 0.13859360 / 61.07 / 1 unverified | -16.5% |

## Attempts

| Scenario | Provider | Requested model | Requested effort | Observed model | Observed effort | Child effort requested | Recommendation | Client execution | Task | USD | Seconds |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | ---: | ---: |
| routing | openai | gpt-6-astra | medium | gpt-6-astra | medium | medium | absent | completed | fail | 0.7611912 | 64.87 |
| routing | openai | gpt-6-astra | medium | gpt-6-astra | medium | medium | present | completed | pass | 0.6138330 | 89.06 |
| routing | openai | gpt-6-luna | medium | gpt-6-luna | medium | medium | absent | completed | fail | 0.01805254 | 45.01 |
| routing | openai | gpt-6-luna | medium | gpt-6-luna | medium | medium | present | completed | fail | 0.02604682 | 48.87 |
| routing | openai | gpt-6.1-terra | medium | gpt-6.1-terra | medium | medium | absent | completed | fail | 0.0529054 | 43.99 |
| routing | openai | gpt-6.1-terra | medium | gpt-6.1-terra | medium | medium | present | completed | fail | 0.0554412 | 43.76 |
| routing | openai | gpt-6.2-astra | medium | gpt-6.2-astra | medium | medium | absent | completed | pass | 0.4285300 | 78.58 |
| routing | openai | gpt-6.2-astra | medium | gpt-6.2-astra | medium | medium | present | completed | pass | 0.2563672 | 49.55 |
| routing | openai | gpt-6.2-sol | medium | gpt-6.2-sol | medium | medium | absent | completed | unverified | 0.1385936 | 61.07 |
| routing | openai | gpt-6.2-sol | medium | gpt-6.2-sol | medium | medium | present | completed | pass | 0.1156676 | 65.91 |

A dash marks an unavailable or inapplicable value. Model and effort describe the starting session. USD includes the team when accounting is available. See `details.json` for observed child models, criterion-level evidence and input fingerprints.

## Recorded pricing bases

- OpenAI Standard short-context API equivalent, 2026-11-29
