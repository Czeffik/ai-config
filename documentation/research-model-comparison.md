# Model recommendations and research cost

## Experiment

On 2026-11-29, five starting models each received the same [Polish routing prompt](../tests/evals/research-topic/cases.json) and the same [Finnish](../tests/evals/research-topic/sources/fi.txt) and [Swedish](../tests/evals/research-topic/sources/sv.txt) library records. Each run explicitly invokes the skill. The prompt assigns one researcher to each language and instructs a separate reviewer to check the draft against both originals. The starting model stays the coordinator throughout. This measures delegated model selection after invocation. The earlier [discovery trials](research-topic-evals.md#pilot-results-2026-11-29) test automatic skill selection.

The entry model and the presence of the recommendation are the two experimental variables. Both arms select recommended mode in a fresh project copy. The prompt authorizes the configured fallback in advance.

| Condition | Finnish and Swedish researchers | Independent reviewer |
| --- | --- | --- |
| Recommendation present | The skill recommends the OpenAI standard tier, GPT-6.1 Terra, for these sources. | GPT-6.1 Terra |
| Recommendation absent | The fixture removes the skill's OpenAI recommendation. Both researchers inherit the coordinator's model. | GPT-6.1 Terra from the global defaults |

Terra as the starting model gives a control pair with the same expected team in both conditions. The runner alternates condition order across model pairs. Root and child reasoning effort are requested at medium. Each cell has one observation. Three pairs could run concurrently, and cache reuse and timing can differ between trials. These runs use local fixtures and ChatGPT authentication. USD figures price token usage at public API Standard rates. Subscription charges and paid-credit debits depend on the account agreement.

## Results

| Starting model | With recommendation (USD) | Without (USD) | Change vs. without | Time with / without (s) |
| --- | ---: | ---: | ---: | ---: |
| GPT-6.2 Astra | 0.3769318 | 0.6418104 | −41.3% | 73 / 73 |
| GPT-6.2 Sol | 0.1068334 | 0.1636524 | −34.7% | 68 / 74 |
| GPT-6 Astra | 0.6032332 | 0.6834736 | −11.7% | 80 / 94 |
| GPT-6.1 Terra | 0.0553442 | 0.0630508 | −12.2% | 49 / 67 |
| GPT-6 Luna | 0.0302483 | 0.02296986* | +31.7% | 77 / 78 |

**Quality and routing.** All ten reports cited the local records, distinguished 48 pickups from an unknown number of people, limited the expansion decision to the report, and identified the Swedish translation. All ten used the expected role models. Nine passed the independent source-read check. In the asterisked Luna run the Terra reviewer sent feedback without opening either file. The coordinator's final answer said the reviewer checked both. Count this run as a process failure and retain its measured cost. The lowest-cost run satisfying the factual, routing and source-read criteria used a Luna coordinator with Terra researchers and reviewer ($0.0302483).

The archived Polish answers normalize temporary file paths. The `fi` and `sv` flags indicate whether the respective source's count appeared in the child's tool output. We separately inspected the reviewer activity in the failed case. [Answers and observed roles](../tests/evals/research-topic/results/2026-11-29/answers.json) · [Per-role tokens and USD](../tests/evals/research-topic/results/2026-11-29/usage.csv)

The two Astra coordinators and Sol used less money with Terra researchers in these runs. The Terra control pair differed by 12.2% despite identical role models. The observed changes include differences in prompt caching, tool use, and generated tokens. Repeat on held-out topics before adopting a general model policy. Total API-equivalent cost of the ten routing runs was **$2.74754796**, including the failed source-read check.

The separate recheck of the earlier all-roles benchmark gave **$0.787454** for GPT-6 Astra and **$0.00993624** for GPT-6 Luna, a ratio of **79.2507**. In that experiment the reviewer used the same model as each coordinator. In the routing matrix the reviewer always used Terra. Compare within the same protocol. [Original experiment and price formula](research-topic-evals.md#matched-cost-comparison-2026-11-29)

## Repeat or extend the scenario

From this checkout, with Python 3, Git, and an authenticated Codex CLI with access to all five models, run the ten billable cells:

```bash
python3 tests/evals/research-topic/matrix.py --jobs 3
```

Each result directory contains the exact prompt, copied configuration, final answer, CLI trace and run metadata. To repeat just one cell, use:

```bash
python3 tests/evals/research-topic/run.py routing --model gpt-6.2-sol --effort medium --recommendation absent
```

The accounting program reads the completed run directories and only their linked sessions from the local Codex CLI state database. Supply the result directory paths printed by the runner as positional arguments to `tests/evals/research-topic/account_usage.py`. Its adapter targets the session format of CLI 0.171.0-alpha.13.2. It sums unique response records per thread, checks those sums against the thread counters, cross-checks coordinator usage against the CLI trace, and prices the model that ran each thread. It rejects unsupported rates, token ranges and missing usage. Count cached tokens once and include reasoning in the output total. No paid tool calls were needed. [Standard model rates](https://developers.openai.com/api/docs/pricing) · [Terra rates](https://developers.openai.com/api/docs/models/gpt-6.1-terra) · [Luna rates](https://developers.openai.com/api/docs/models/gpt-6-luna)

When a model-selection skill exists, add a third condition to the same five-model matrix. Give the selector the brief and the available provider configuration. Keep the inputs and acceptance criteria fixed. Record the selector model, its decision, the actual role models and the selector's own usage. Compare the cost of the entire accepted report against both baselines. If evaluating selection of the coordinator itself, allow a handoff in a separate experiment and account for the initial session too.
