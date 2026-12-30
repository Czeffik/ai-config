# Research diagnostics

Use these optional experiments to investigate delegation, model routing and cost. Their strict process checks answer different questions from the [shared skills and rules comparison](evaluations.md). Keep diagnostic batches private. The previous reports, historical translations, source measurements and audit tests are available at Git revision `d20d216`.

## Compare delegation

From the repository root, this command starts three live attempts with the same coordinator and reasoning effort. It requires the authenticated Codex CLI, access to the configured researcher model and model usage for all participants.

```bash
uv run tests/evals_runner/matrix.py --live --scenario topics --scenario solo --scenario narrow --model gpt-6.2-sol --effort low
```

`topics` and `solo` use the same two independent questions, fictional English archive records and factual rubric. Only `topics` requests separate researchers. The two short records fit in a single read, so `solo` checks the default decision to work directly. Earlier trials requested solo work explicitly and left the split implicit. Compare within each pair using the recorded prompt and skill revisions.

The effort flag here controls the coordinator only. Workers use the configured tier and effort for their role. Record each worker's actual model and effort. Check assignments, source reads and citations before comparing whole-team cost and elapsed time. Repeat with the order reversed and include failures and corrections in the cost per accepted answer for each strategy. The batch total combines different scenarios. Assess `narrow` separately to test whether a single question avoids unnecessary workers.

## Compare recommendations

For a new measurement, install Git and authenticate the chosen client on your `PATH` for a model your account can run. The following command uses Codex and OpenAI. It starts exactly **two live attempts**. Both count toward the account's usage, including any researchers and reviewer the coordinator launches.

```bash
uv run tests/evals_runner/matrix.py --live --scenario routing --model gpt-6-luna --effort low
```

1. The runner prepares a fresh project for each attempt. Both receive the same English brief and the same two source files. The prompt explicitly invokes the skill and keeps the selected model as coordinator throughout.
2. In the `present` condition, the project copy contains the selected provider's recommendation. In the `absent` condition, the runner removes that recommendation. The prompt authorizes the configured fallback. With the repository's OpenAI configuration, the expected teams are shown below.

   | Condition | Coordinator | Two researchers | Reviewer |
   | --- | --- | --- | --- |
   | Present | GPT-6 Luna | GPT-6.1 Terra | GPT-6.1 Terra |
   | Absent | GPT-6 Luna | GPT-6.2 Sol | GPT-6.2 Sol |

3. Each coordinator launches and instructs its team. The absent condition uses the configured worker and reviewer defaults. This example explicitly requests low effort for all roles, overriding the configured effort. Check observed assignments against the prompt and configuration saved for each run.
4. The runner prints the raw run location and saves `summary.md`, `summary.csv` and `details.json` in a fresh directory under `tests/evals/results/`. `--results-dir DIRECTORY` selects a different parent directory. The raw runs contain the participant workspace, exact prompt, client trace, diagnostic output, run metadata and any final answer.

Repeat `--model` or `--effort` to select several coordinators or reasoning levels. Each distinct model/effort combination costs two attempts for `routing`. For example, the following explicit selection starts eight attempts. The live matrix requires at least one explicit `--model` or a saved `--preset`. Its defaults are scenario `routing` and effort `medium`. For `cost` and `routing`, the prompt asks children to use the selected coordinator effort. Pass `--child-effort low` to keep the requested child effort fixed while varying coordinator effort. Check the observed effort where the client exposes it.

```bash
uv run tests/evals_runner/matrix.py --live --scenario routing \
  --model gpt-6-luna --model gpt-6.1-terra --effort low --effort medium
```

### Other providers and scenarios

- Choose portable effort values `default`, `low`, `medium` or `high`. The runner maps effort for the selected provider and client, and checks every combination before starting a live matrix. Choose one label if two `--effort` values share a client setting. Use `--effort default` to omit the effort option when starting the coordinator. Use `--child-effort default` to request omission when launching children. The run records the portable root request and mapped client effort separately from any observed effective effort.
- To use a different coordinator on the same provider, pass its exact model ID to `--model`. The account also needs access to the models assigned to child roles.
- For Claude Code, pass `--provider anthropic --client claude`. For another endpoint configured in Codex, pass its configured key with `--provider PROVIDER_ID --client codex`. If that key is absent from the shipped configuration, pass `--models-config FILE` for every scenario, including direct scenarios using default effort. Start from [models.json](../config/models.json) and add the provider's tier mapping and supported client effort mappings. See the [model selection guide](../config/agent-tiers.md) for accepted role and tier formats.
- The `routing` scenario also requires a `skills.research-topic.recommendations` entry for the selected provider. The repository ships a candidate for OpenAI. For another provider, add a candidate to the file passed in `--models-config`. Record the source pair in its scope and set the `researcher` and `source_reviewer` entries. Each entry can set its tier and effort independently.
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

The diagnostic cases select named groups of [typed fields and citations](../tests/evals/cases/diagnostics/fields.json). The direct rewrite uses a quantity and a unit. The workflow trace checks are specific to these routing investigations. Add new skill comparisons through the [shared evaluation catalog](evaluations.md).

See the [current prompts](../tests/evals/cases/diagnostics/cases.json) and the [grading rubric](../tests/evals_runner/src/domain/grading.py). The `sourceDirectory` field selects a fixture collection to copy into the participant's `sources` directory. Use `checks.assignment` for a specific division of work without the edition workflow's mandatory reviewer. Both library editions represent the same report. It covered only the Harbor branch from March 1 through May 31, 2025, counted 48 pickups, did not record the number of individual customers, and documented no expansion decision as of the report date.

## Grade the cases

Grading runs offline without a judge model. The runner stores the UTC start time and rubric for every attempt. Successful runs also record the grading protocol version, answer key and hashes for the prompt, project, answer, trace and observations in `run.json` outside the participant project. Only the evaluation prompts request structured findings. Normal skill output stays free-form. Compare trials using the same protocol. Use the original measurement revision to inspect older runs that lack these records.

The [factual checks](../tests/evals_runner/src/domain/fact_checks.py) require a JSON object with the requested fields, exact types and the supporting file and line for each claim. An unknown count must remain unknown. A correct value with the wrong citation fails. Duplicate or extra fields and a successful client returning a blank answer also fail. Keep the key and citation lines in sync when changing fixtures. The `translation` control keeps its natural prompt. Whole-sentence regular expressions check the quantity, unit and trial attribution. Unrecognized wording stays unverified.

The [workflow checks](../tests/evals_runner/src/domain/workflow_checks.py) compare observed participants with the saved model configuration and prompt. They check skill loading, direct work or delegation, separate contexts, source reads and the order of returned notes. For review cases the benchmark asks for the final JSON draft and an exact `APPROVED` reply. A review passes automatically only when the last handoff shows the delivered draft with citations, followed by reads of both originals and timely approval. Missing or encrypted evidence and ambiguous aliases can leave checks open.

The runner saves local `observations.json` after measuring execution time. It records the hashes of these observations and the client trace in `run.json`. Keep the raw run private. Regrading reads the saved observations offline and rejects changed inputs, answers or traces. Codex cost accounting still needs the linked session records.

Run `uv run tests/evals_runner/grading.py "$trial"` on a raw run. A full pass requires successful execution and a pass on every applicable criterion. Any confirmed failure yields `fail`. Otherwise missing evidence or a client error yields `unverified`. Use `--template` only for unresolved checks. Independent evidence can settle an open check or identify a failure. A manual pass cannot override a demonstrated failure.

To record an independent assessment, set `trial` to an individual raw run directory printed by the runner. The first command displays available local evidence. The second creates an editable rubric only if an assessment file does not already exist. Fill in each status and the evidence supporting it.

```bash
uv run tests/evals_runner/grading.py "$trial" --evidence
if [ ! -e "$trial/assessment.json" ]; then
  uv run tests/evals_runner/grading.py "$trial" --template > "$trial/assessment.json"
fi
```

Collect the selected raw run directories again to write a fresh snapshot with the assessment. This reads local files and makes zero model calls. For Codex, collect on the machine that holds the linked session records. To include both conditions in the updated report, pass both raw directories in the same command. For example, set `batch` to the path printed after `Raw runs` for the two-attempt routing command above.

```bash
uv run tests/evals_runner/matrix.py --collect "$batch/001-present" "$batch/001-absent"
```

`summary.md` and `summary.csv` let you compare runs by scenario, provider, coordinator, effort and condition. `details.json` adds answers, assessment evidence, input and trace hashes, role observations and accounting details. Compare runs with matching input hashes. Count repeated collections of a trace only once. Run `uv run tests/evals_runner/matrix.py` to print the latest current snapshot, or pass `--report` with that snapshot's `details.json` to display a specific saved report.
