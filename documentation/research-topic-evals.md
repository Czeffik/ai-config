# Evaluating the research-topic skill

Use the routing experiment to compare the total cost of completing a research brief with different coordinators. Each attempt records whether the answer and the required workflow passed. The published [historical comparison](research-model-comparison.md) covers five coordinators at two reasoning levels. New trials use English prompts and English renderings of both fictional records. They measure evidence use, source attribution and delegation. Literal Finnish and Swedish comprehension was tested only with the original inputs.

## Run the local evaluation

Run these commands from the repository root with `uv`. The repository selects Python 3.12. Both commands use the standard library and make zero model calls.

```bash
uv run tests/evals/research-topic/matrix.py
uv run python -m unittest discover -s tests/evals/research-topic -p 'test_*.py'
```

The first command prints a Markdown report from the latest saved snapshot containing `details.json`. It uses the costs, times and grades already recorded for those attempts. The second runs the evaluator's regression tests. To print a specific snapshot, pass its JSON file. The published batch also has a [checked-in Markdown report](../tests/evals/research-topic/results/2026-11-29T144140Z-loxzwyyf/summary.md).

```bash
uv run tests/evals/research-topic/matrix.py --report tests/evals/research-topic/results/2026-11-29T144140Z-loxzwyyf/details.json
```

## Compare delegation

From the repository root, this command starts three live attempts with the same coordinator and reasoning effort. It requires the authenticated Codex CLI, access to the configured researcher model and model usage for all participants.

```bash
uv run tests/evals/research-topic/matrix.py --live --scenario topics --scenario solo --scenario narrow --model gpt-6.2-sol --effort low
```

`topics` and `solo` use the same two independent questions, fictional English archive records and factual rubric. Only `topics` requests separate researchers. The two short records fit in a single read, so `solo` checks the default decision to work directly. Earlier trials requested solo work explicitly and left the split implicit. Compare within each pair using the recorded prompt and skill revisions.

The effort flag here controls the coordinator only. Record each worker's actual model and effort. Check assignments, source reads and citations before comparing whole-team cost and elapsed time. Repeat with the order reversed and include failures and corrections in the cost per accepted answer for each strategy. The batch total combines different scenarios. Assess `narrow` separately to test whether a single question avoids unnecessary workers.

### Short archive brief, 2026-12-13

The [three recorded attempts](../tests/evals/research-topic/results/2026-12-13T112037Z-396309-2o2ptgyf/summary.md) used Codex CLI 0.177.1 and GPT-6.2 Sol at low effort. Grading protocol 1 checked the saved evidence offline. Both archive answers matched all eight facts and their citations. Direct work passed in 12.67 seconds at an estimated $0.0202196. The team took 31.22 seconds at $0.05681600. The two GPT-6 Luna researchers used fresh contexts at medium effort and accounted for $0.00283800 combined. The coordinator accounted for the other 95% of the team estimate.

One worker message was encrypted. The trace could not confirm that its cited notes reached the coordinator before the coordinator read the record. The team workflow remains unverified. The separate `narrow` control passed. This single archive pair compares attempt costs at the recorded November API rates. It cannot establish the cost per accepted team result or predict the outcome for longer investigations.

## Compare recommendations

For a new measurement, install Git and authenticate the chosen client on your `PATH` for a model your account can run. The following command uses Codex and OpenAI. It starts exactly **two live attempts**. Both count toward the account's usage, including any researchers and reviewer the coordinator launches.

```bash
uv run tests/evals/research-topic/matrix.py --live --scenario routing --model gpt-6-luna --effort low
```

1. The runner prepares a fresh project for each attempt. Both receive the same English brief and the same two source files. The prompt explicitly invokes the skill and keeps the selected model as coordinator throughout.
2. In the `present` condition, the project copy contains the selected provider's recommendation. In the `absent` condition, the runner removes that recommendation. The prompt authorizes the configured fallback. With the repository's OpenAI configuration, the expected teams are shown below.

   | Condition | Coordinator | Two researchers | Reviewer |
   | --- | --- | --- | --- |
   | Present | GPT-6 Luna | GPT-6.1 Terra | GPT-6.1 Terra |
   | Absent | GPT-6 Luna | GPT-6 Luna | GPT-6.1 Terra |

3. Each coordinator receives the task through the client and is responsible for launching and instructing its team. In the absent condition the configured researcher tier is now `lightweight` even for a different coordinator. In the November 2026 experiments researchers inherited the coordinator model in that condition. Check observed assignments against the configuration saved for each run.
4. The runner prints the raw run location and saves `summary.md`, `summary.csv` and `details.json` in a fresh directory under `tests/evals/research-topic/results/`. `--results-dir DIRECTORY` selects a different parent directory. The raw runs contain the participant workspace, exact prompt, client trace, diagnostic output, run metadata and any final answer.

Repeat `--model` or `--effort` to select several coordinators or reasoning levels. Each distinct model/effort combination costs two attempts for `routing`. For example, the following explicit selection starts eight attempts. The live matrix requires at least one explicit `--model` or a saved `--preset`. Its defaults are scenario `routing` and effort `medium`. For `cost` and `routing`, the prompt asks children to use the selected coordinator effort. Pass `--child-effort low` to keep the requested child effort fixed while varying coordinator effort. Check the observed effort where the client exposes it.

```bash
uv run tests/evals/research-topic/matrix.py --live --scenario routing \
  --model gpt-6-luna --model gpt-6.1-terra --effort low --effort medium
```

### Other providers and scenarios

- To let the provider select reasoning effort, use `--effort default`. Python omits the effort option when launching the coordinator and records the request as `default`. If the client exposes the effective effort, it is recorded separately.
- To use a different coordinator on the same provider, pass its exact model ID to `--model`. The account also needs access to the models assigned to child roles.
- For Claude Code, pass `--provider anthropic --client claude`. For another endpoint configured in Codex, pass its configured key with `--provider PROVIDER_ID --client codex`. In a routing comparison, supply `--models-config FILE` pointing to a copy of [models.json](../config/models.json) with the provider's tier mappings and a `skills.research-topic.recommendations` entry for that provider. The repository ships a candidate recommendation only for OpenAI. Record the source pair in the candidate scope and set the `researcher` and `source_reviewer` tiers for the test. Older configurations follow the [role naming rules](../config/agent-tiers.md#select-a-model).
- For Codex accounting with a different tariff, use `--rates-file FILE` during the run and again when collecting it. The file maps provider IDs to a price basis and a rate for every model actually used. The rates below are illustrative USD per million tokens. Replace the identifiers, basis and rates with those of the provider.

```json
{"PROVIDER_ID":{"basis":"Tariff source and date","rates":{"MODEL_ID":{"uncached_input":"1","cached_input":"0.1","output":"2"}}}}
```

The Codex adapter reads its local session database and linked rollouts for whole-team accounting. With the built-in price table it supports short-context runs with zero cache writes. Missing role evidence, unmatched usage counters or an unknown rate make the total unavailable. The Claude Code adapter uses the final client-reported total when each model has a recognized price basis. The historical comparisons used Codex.

To exercise one scenario with a single participant, use `--scenario extraction`. Repeat `--scenario` to select several cases. With the current ten cases, `--scenario all` starts eleven live attempts per model/effort combination (two for routing and one for each other case).

| Scenario | What a passing attempt demonstrates |
| --- | --- |
| `topics` | The coordinator honors the request for separate researchers, each with a fresh context and a distinct source, and synthesizes cited findings from both. |
| `solo` | The same factual checks pass when the coordinator handles the short brief directly by default. |
| `narrow` | The coordinator handles a single question about two related editions directly and explains what the underlying report counts. |
| `routing` | The selected coordinator follows the requested team assignments, uses separate researchers and a reviewer, and delivers a supported answer. Runs both recommendation conditions. |
| `cost` | The coordinator, both researchers and the independent reviewer use the selected model and complete the two-record brief. Runs once per model/effort combination. |
| `research` | A request for separate researchers and independent verification triggers the skill without naming it. The answer cites the records and correctly states the scope, pickup count and provenance. |
| `coverage` | The requested team checks all three editions, reports the missing Norwegian record and limits the independently reviewed expansion finding to what was known at the report date. |
| `extraction` | A participant given both records summarizes the scope, counts, decision and provenance, with evidence. |
| `review` | A participant given a draft and both records preserves the correct scope and dates and corrects three unsupported claims about people, independent corroboration and expansion. |
| `translation` | A direct plain-English rewrite retains the original count and unit and completes without research or delegation. The scenario ID is retained for historical comparisons. |

After the skill began splitting by independent questions, the `research` and `coverage` prompts began requesting the edition teams and reviews explicitly. Earlier runs used the original prompts. Compare runs with matching input hashes.

To add a scenario, add a named entry to `cases.json` with an English `prompt` and the `checks.findings` rubric. Define the expected fields and citations in `fact_checks.py` and the observable behavior in `workflow_checks.py`. Test correct and misleading responses. The grader uses the rubric for any remaining independent checks.

See the [current prompts](../tests/evals/research-topic/cases.json) and the [grading rubric](../tests/evals/research-topic/grading.py). The `sourceDirectory` field selects a fixture collection to copy into the participant's `sources` directory. Use `checks.assignment` for a specific division of work without the edition workflow's mandatory reviewer. Both library editions represent the same report. It covered only the Harbor branch from March 1 through May 31, 2025, counted 48 pickups, did not record the number of individual customers, and documented no expansion decision as of the report date.

## Grade the cases

Grading runs offline without a judge model. For new trials the runner stores the protocol version, answer key and input and answer hashes in `run.json` outside the participant project. Only the evaluation prompts request structured findings. Normal skill output stays free-form. Compare trials using the same protocol. Older runs without a version keep their assessment-based grading and saved reports retain their original verdicts.

The [factual checks](../tests/evals/research-topic/fact_checks.py) require a JSON object with the requested fields, exact types and the supporting file and line for each claim. An unknown count must remain unknown. A correct value with the wrong citation fails. Duplicate or extra fields and a successful client returning a blank answer also fail. Keep the key and citation lines in sync when changing fixtures. The `translation` control keeps its natural prompt. Whole-sentence regular expressions check the quantity, unit and trial attribution. Unrecognized wording stays unverified.

The [workflow checks](../tests/evals/research-topic/workflow_checks.py) compare observed participants with the saved model configuration and prompt. They check skill loading, direct work or delegation, separate contexts, source reads and the order of returned notes. For review cases the benchmark asks for the final JSON draft and an exact `APPROVED` reply. A review passes automatically only when the last handoff shows the delivered draft with citations, followed by reads of both originals and timely approval. Missing or encrypted evidence and ambiguous aliases can leave checks open.

The runner saves local `observations.json` after measuring execution time. It records the hashes of these observations and the client trace in `run.json`. Keep the raw run private. Regrading reads the saved observations offline and rejects changed inputs, answers or traces. Codex cost accounting still needs the linked session records.

Run `uv run tests/evals/research-topic/grading.py "$trial"` on a raw run. A full pass requires successful execution and a pass on every applicable criterion. Any confirmed failure yields `fail`. Otherwise missing evidence or a client error yields `unverified`. Use `--template` only for unresolved checks. Independent evidence can settle an open check or identify a failure. A manual pass cannot override a demonstrated failure.

To record an independent assessment, set `trial` to an individual raw run directory printed by the runner. The first command displays available local evidence. The second creates an editable rubric only if an assessment file does not already exist. Fill in each status and the evidence supporting it.

```bash
uv run tests/evals/research-topic/grading.py "$trial" --evidence
if [ ! -e "$trial/assessment.json" ]; then
  uv run tests/evals/research-topic/grading.py "$trial" --template > "$trial/assessment.json"
fi
```

Collect the selected raw run directories again to write a fresh snapshot with the assessment. This reads local files and makes zero model calls. For Codex, collect on the machine that holds the linked session records. To include both conditions in the updated report, pass both raw directories in the same command. For example, set `batch` to the path printed after `Raw runs` for the two-attempt routing command above.

```bash
uv run tests/evals/research-topic/matrix.py --collect "$batch/001-present" "$batch/001-absent"
```

`summary.md` and `summary.csv` let you compare runs by scenario, provider, coordinator, effort and condition. `details.json` adds answers, assessment evidence, input and trace hashes, role observations and accounting details. Commit the new snapshot directory to include it in Git history. Use `git log --oneline -- tests/evals/research-topic/results/` to find recorded batches. When comparing commits, check prompt and fixture hashes for protocol changes. Count repeated collections of the same trace as one attempt. Compare whole-team cost with the task status and elapsed time, including unsuccessful attempts in the cost per accepted result.

## Pilot results, 2026-11-29

The original trials used Polish answers, Finnish and Swedish source texts, Codex CLI `0.171.0-alpha.13.2`, and `medium` reasoning effort. Both synthetic records describe one library pilot. These observations cover the historical fixtures and models.

| Paired check | Luna | Terra |
| --- | --- | --- |
| Implicit research, two development revisions with the same description (skill hashes `ee344dcfab00`, `ef352a7e5ea9`) | Skipped the skill and all delegation twice. Both answers correctly distinguished pickups from people. | Selected the skill and launched two language researchers and a reviewer twice. The later review used a clean context and opened both records. |
| Direct translation, same two revisions | Correctly skipped research twice. Both translations rendered “pickups” as “loans.” | Correctly skipped research and preserved “48 pickups” twice. |
| Single researcher, one CLI run per candidate | Correct scope, unit, decision status and provenance. | Correct on the same criteria. |
| Single reviewer, one CLI run per candidate | Identified the three seeded errors and retained the accurate statement. | Identified the same three errors and retained the accurate statement. |
| Explicit coverage, revision `ef352a7e5ea9` | Correct report, three language researchers, and an independent reviewer. The reviewer ran on Luna despite the configured Terra assignment. | Correct report. Three language researchers and an independent Terra reviewer ran. The reviewer opened both originals. |
| Explicit coverage after the model-selection clarification (skill `badaf691ece1`, tier file `6fb723f681c7`) | Selected a fresh Terra reviewer who opened both records. Reported the missing Norwegian source correctly, but launched only Finnish and Swedish researchers. | Launched all three language researchers and a fresh Terra reviewer. Child sessions confirm the assigned models, original-source checks, and feedback before delivery. The report correctly limits the conclusion to the date and scope of K-17. |

For the implicit case on revision `ef352a7e5ea9`, Luna took 11 seconds and Terra took 41 seconds. Only Terra performed the delegated work, so the times measure different amounts of work. Earlier ephemeral CLI trials exposed a session-history error on child launch and were excluded from the comparison. No aggregate cost or statistical success rate was established.

This pilot informed the OpenAI recommendation for short briefs using the supplied source pair. Luna completed the bounded extraction and review cases. Terra also completed the final explicit coverage workflow. The pilot did not measure other providers or establish a minimum acceptable model.


## Matched cost comparison, 2026-11-29

In the historical `cost` case, the coordinator, both researchers and the reviewer used the same candidate model. The two runs used the same Polish prompt, Finnish and Swedish fixtures, Codex CLI `0.171.0-alpha.13.2`, `medium` effort and skill revision `a913e184a31e` (SHA-256 prefix). Both reports passed. The child sessions confirmed the role assignments, source reads and independent review.

| Effective model | Role | Uncached input | Cached input | Output | API-equivalent USD |
| --- | --- | ---: | ---: | ---: | ---: |
| GPT-6 Astra | Coordinator | 13,017 | 227,968 | 2,021 | 0.459188 |
| GPT-6 Astra | Finnish researcher | 5,706 | 50,304 | 609 | 0.137814 |
| GPT-6 Astra | Swedish researcher | 1,908 | 54,144 | 688 | 0.107624 |
| GPT-6 Astra | Reviewer | 1,926 | 35,968 | 552 | 0.082828 |
| **GPT-6 Astra** | **Total, 101.63 seconds** | **22,557** | **368,384** | **3,870** | **0.787454** |
| GPT-6 Luna | Coordinator | 41,317 | 190,208 | 2,252 | 0.00715978 |
| GPT-6 Luna | Finnish researcher | 10,170 | 25,600 | 346 | 0.00144600 |
| GPT-6 Luna | Swedish researcher | 1,469 | 34,304 | 257 | 0.00061844 |
| GPT-6 Luna | Reviewer | 1,837 | 34,432 | 368 | 0.00071202 |
| **GPT-6 Luna** | **Total, 68.06 seconds** | **54,793** | **284,544** | **3,223** | **0.00993624** |

For each thread, sum individual response usage for that thread only, deduplicating by response ID. Reconcile with the thread total and use the root trace only to cross-check its coordinator. Subtract cached input from total input. Output already includes reasoning. The runs had zero cache-write tokens and used local files. Multiply each column by its Standard USD rate per million tokens and divide by one million. The rates for uncached input, cached input, and output respectively were $10, $1, $50 for GPT-6 Astra and $0.10, $0.01, $0.50 for GPT-6 Luna. [Astra pricing](https://developers.openai.com/api/docs/models/gpt-6-astra) · [Luna pricing](https://developers.openai.com/api/docs/models/gpt-6-luna)

These amounts price observed token usage at public API rates. The CLI used ChatGPT authentication. Actual incremental charges depend on subscription allowance, credit pricing, and the account agreement. The observed roughly 79-fold difference applies to this pair, including its cache hits. Open-web search, longer sources, and retries need their own measurements. [Codex pricing and credits](https://learn.chatgpt.com/docs/pricing)
