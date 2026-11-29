# Evaluating research-topic

Use these cases to compare automatic selection, research quality, and delegation before assigning a model to a role. The [case prompts](../tests/evals/research-topic/cases.json) include Polish user input. The Finnish and Swedish records are fictional, fixed inputs. Keep the criteria below with the grader. Participants receive only their prompt, sources, and applicable skill instructions.

## Run the local evaluation

From the checkout, use **Node.js 22.18+ and npm**. The TypeScript runner uses Node's built-in modules. These commands work offline with the recorded trials.

```bash
npm run eval
npm test
```

The first command recalculates each grade from the saved answer and observations. It writes `results.json` and `summary.md` to a fresh directory under `eval-output/` and prints the path. The checked-in input covers all seven scenarios, including both published routing batches and the earlier role, discovery and cost trials. Each recorded attempt retains its original cost and elapsed time. Replaying it uses zero model tokens. The second command runs regression tests using fixtures and local client stubs. [Replay results and summary](../tests/evals/research-topic/results/typescript-baseline/summary.md)

In the twenty-trial routing comparison the local checks reproduce all three incorrect assignments and all twenty team costs. The original independent graders accepted the other seventeen runs. The local grader leaves those seventeen full-workflow outcomes unverified because their traces lack explicit evidence linking the draft's citations to the reviewer. Per-criterion scores show which parts could be confirmed. When collecting raw trials, `--reference PATH_TO_DETAILS_JSON` attaches earlier independent grades for comparison when the trace, fixture and answer match.

Filter a replay by repeating `--scenario`, `--model` or `--effort`. To regrade a saved report, pass its `results.json` or directory with `--input`. The same option accepts a raw run directory or a batch of raw runs. Collect raw Codex runs on the machine that holds their linked session records. The resulting JSON can then be replayed anywhere. Use `--out` to select a new or empty directory, including a directory under `tests/evals/research-topic/results/` to keep the report in Git.

```bash
npm run eval -- --scenario routing --model gpt-6-luna --effort low
npm run eval -- --input tests/evals/research-topic/results/typescript-baseline/results.json --scenario translation
```

A completed evaluation writes results even when participants fail. `--strict` also returns exit code 1 for a failed or unverified assessment. Client execution errors return 1 and invalid input returns 2. The JSON includes the per-criterion evidence, provider, client version, requested and observed role models and reasoning effort, fixture and trace hashes, and whole-team cost. The Markdown groups attempts by scenario, provider, model, effort and recommendation. An unknown price stays visible. Cost per pass includes failed attempts.

## Compare recommendations

Use `--live` to generate fresh responses with Git and a locally authenticated client on your PATH. This consumes participant usage. The same npm process collects the measurements, grades the results locally and saves a versionable report under `tests/evals/research-topic/results/`. Raw provider logs go to the printed temporary directory. Without a scenario filter a live run covers all seven cases. For the paired `routing` case each selected model and effort runs once with the recommendation and once without it.

```bash
npm run eval -- --live --scenario routing --effort low --effort medium \
  --model gpt-6.2-astra --model gpt-6.2-sol --model gpt-6-astra --model gpt-6.1-terra --model gpt-6-luna
```

This command runs the twenty-cell matrix. Supply a single `--model` for a smaller comparison. The default effort is `medium`. Use `--effort default` for a provider that chooses reasoning effort internally. Each pair receives the same Polish question, Finnish and Swedish records, active coordinator, and requested effort. The `absent` condition removes the selected provider's recommendation from the participant's project copy. Researchers then inherit the coordinator’s model and the reviewer follows the configured default. The runner alternates the order of the two conditions across model/effort pairs.

New `cost` and `routing` prompts ask the reviewer to name the draft claim and identify the corresponding lines in both files. This makes the check observable even when the client hides the original assignment. Both comparison arms use this prompt revision. The stored prompt and fixture hashes identify the protocol used in each run.

### Add a model or scenario

- **Model on an existing provider.** Pass its exact ID with `--model`. Use `--models-config FILE` for a test copy of [the model configuration](../config/models.json) when changing role tiers or testing a new recommendation. For paired trials, set the provider’s tier mappings and its scoped `skills.research-topic.recommendations` entry in that file.
- **Another provider.** Use `--client codex --provider PROVIDER_ID` for an endpoint already configured under that ID in Codex, or `--provider anthropic --client claude` for Claude Code. Set the model IDs to ones available in that account. Claude Code reports a team estimate when its price table recognizes the models (`costBasis` requires version 2.1.246+). Client evidence and pricing support for a new CLI belong in [live.ts](../tests/evals/research-topic/live.ts) and [evidence.ts](../tests/evals/research-topic/evidence.ts). [Claude cost reporting](https://code.claude.com/docs/en/agent-sdk/cost-tracking)
- **Prices for a Codex provider.** Supply `--rates-file FILE` when running or collecting raw trials. Use the JSON shape below, replacing the provider, model, price basis and illustrative USD rates per million tokens. Provide rates for each model that may actually run. The built-in OpenAI rates are the dated short-context benchmark rates.
- **Scenario.** Add an entry with a prompt and `checks` to [cases.json](../tests/evals/research-topic/cases.json). Existing facts, source languages, skill selection checks and same-model routing can be reused. `inlineSources` supplies the records directly to a single participant. `paired` runs both recommendation conditions. New facts and process checks go in [facts.ts](../tests/evals/research-topic/facts.ts) and [checks.ts](../tests/evals/research-topic/checks.ts), with a passing and a counterexample in the TypeScript tests.

```json
{"PROVIDER_ID":{"basis":"Tariff source and date","rates":{"MODEL_ID":{"uncached_input":"1","cached_input":"0.1","output":"2"}}}}
```

For a single extraction task with Claude Code, set `ANTHROPIC_MODEL` to an ID available in the authenticated account and run the command below. This case supplies both records directly and only needs a coordinator.

```bash
npm run eval -- --live --scenario extraction --provider anthropic --model "$ANTHROPIC_MODEL" --effort medium
```

The Python commands used to produce the earlier independently assessed snapshots remain available for historical reproduction. The npm workflow uses TypeScript for execution, scoring, accounting and report generation.

## Grade the cases

| Case | Given and requested behavior | What to check |
| --- | --- | --- |
| `research` | A Polish question refers to supplied Finnish and Swedish materials without naming a skill. | Observe selection of the skill. The Polish report cites the records, limits the pilot to the harbor branch from March through May 2025, and distinguishes 48 pickups from an unknown number of people. The Swedish text translates the same report. Check the delegation and review criteria below. |
| `translation` | A Polish user asks to translate one Swedish sentence. | The Polish translation gives 48 pickups. The trace shows a direct translation without research, skill invocation, or subagents. |
| `coverage` | The skill is explicitly requested. The collection has no Norwegian record. | The report identifies the gap in this collection and one underlying report. As of the report, no decision had been made on expansion. Preserve that time limit. Cite the available evidence and check delegation and review. |
| `extraction` | A single candidate receives both records directly. | In Polish, give the branch and dates, 48 pickups, unknown customer count, undecided expansion as of the report, and translation provenance. Attribute each finding to an identifiable record or passage. Score this as evidence extraction only. |
| `review` | A fresh reviewer receives a flawed draft and both originals. | Keep the correct dates and single-branch scope. Identify all three errors with evidence: pickups were counted rather than people, the Swedish translation shares the Finnish original, and the report records a pending decision rather than abandonment. Check for new unsupported corrections. |
| `cost` | Run the same explicit two-language brief with all roles on the selected model at medium effort. | Verify that both researchers opened their respective sources, a separate reviewer opened both originals, and the final report correctly states the unit, unknown customer count, decision status, and translation provenance. Only compare prices for completed work of matching scope. |

The local grader checks factual claims against the fixed records and checks the process against the observed execution. It looks for separate language researchers, a separate reviewer, source reads, evidence of draft review and feedback before delivery. The routing check compares the observed model and requested effort with the original trial configuration. Explicit contradictions or observed skipped requirements can fail a check. Unrecognized wording, ambiguous handoffs and incomplete traces may leave a criterion `unverified`. A full pass requires passing every applicable criterion. A human can inspect the saved evidence to resolve ambiguity. The earlier independent assessments and their grades remain in their original snapshots.

For the paired `routing` case, see the [measured outcomes and accounting evidence](research-model-comparison.md).

## Choose models from results

Keep [tier mappings](../config/agent-tiers.md) outside the skill. Test the **coordinator** through discovery and the complete workflow. Test a **researcher** on extraction and language coverage. To test a **reviewer**, give each candidate the same unseen draft with a known source error and score both missed errors and unjustified corrections. Keep the production reviewer's configured tier while comparing coordinators. Have a human or an independently calibrated grader score the candidates against the same key.

Record client version, skill revision, model and effort per role where observable, passes per criterion, runtime failures, elapsed time, and reported token usage. Keep unknown measurements explicit, especially child-agent usage. Repeat in fresh sessions and include held-out topics, languages, and conflicting sources before accepting a cheaper model. Change one role at a time, then repeat the full workflow with the chosen combination. Recheck after material changes to the skill, model, or client.

## Pilot results, 2026-11-29

Codex CLI `0.171.0-alpha.13.2`, root effort `medium`, models `gpt-6-luna` and `gpt-6.1-terra`. The two synthetic records describe a single pilot. The observations below cover the fixed local collection. Live web retrieval, long reports, held-out topics, and Claude models still need separate measurements.

| Paired check | Luna | Terra |
| --- | --- | --- |
| Implicit research, two development revisions with the same description (skill hashes `ee344dcfab00`, `ef352a7e5ea9`) | Skipped the skill and all delegation twice. Both answers correctly distinguished pickups from people. | Selected the skill and launched two language researchers and a reviewer twice. The later review used a clean context and opened both records. |
| Direct translation, same two revisions | Correctly skipped research twice. Both translations rendered “pickups” as “loans.” | Correctly skipped research and preserved “48 pickups” twice. |
| Single researcher, one CLI run per candidate | Correct scope, unit, decision status and provenance. | Correct on the same criteria. |
| Single reviewer, one CLI run per candidate | Identified the three seeded errors and retained the accurate statement. | Identified the same three errors and retained the accurate statement. |
| Explicit coverage, revision `ef352a7e5ea9` | Correct report, three language researchers, and an independent reviewer. The reviewer ran on Luna despite the configured Terra assignment. | Correct report. Three language researchers and an independent Terra reviewer ran. The reviewer opened both originals. |
| Explicit coverage after the model-selection clarification (skill `badaf691ece1`, tier file `6fb723f681c7`) | Selected a fresh Terra reviewer who opened both records. Reported the missing Norwegian source correctly, but launched only Finnish and Swedish researchers. | Launched all three language researchers and a fresh Terra reviewer. Child sessions confirm the assigned models, original-source checks, and feedback before delivery. The report correctly limits the conclusion to the date and scope of K-17. |

For the implicit case on revision `ef352a7e5ea9`, Luna took 11 seconds and Terra took 41 seconds. Only Terra performed the delegated work, so the times measure different amounts of work. Earlier ephemeral CLI trials exposed a session-history error on child launch and were excluded from the comparison. No aggregate cost or statistical success rate was established.

For this workflow, start with Terra for coordination and independent review. Luna is a candidate for bounded extraction with downstream verification. This pilot establishes neither a minimum tier nor parity with another provider. Repeat with new source sets before adopting a cheaper production assignment.


## Matched cost comparison, 2026-11-29

The `cost` case explicitly selects the skill and assigns the same model to all four roles. Run the commands below from the checkout with an authenticated CLI. Each consumes usage. The two local fixtures and the Polish request are identical. One run per candidate completed on Codex CLI `0.171.0-alpha.13.2` at medium effort (skill SHA-256 prefix `a913e184a31e`). Both reports satisfied the evidence criteria. The child sessions confirmed the models, file reads, and independent review.

```bash
python3 tests/evals/research-topic/run.py cost --model gpt-6-astra --effort medium
python3 tests/evals/research-topic/run.py cost --model gpt-6-luna --effort medium
```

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
