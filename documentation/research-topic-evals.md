# Evaluating research-topic

Use these cases to compare automatic selection, research quality, and delegation before assigning a model to a role. The [case prompts](../tests/evals/research-topic/cases.json) include Polish user input. The Finnish and Swedish records are fictional, fixed inputs. Keep the criteria below with the grader. Participants receive only their prompt, sources, and applicable skill instructions.

## Run a case

From the checkout, use Python 3, Git, and an authenticated Codex CLI with access to the candidate model. This example runs the implicit research case. It uses the current account and consumes model usage.

```bash
python3 tests/evals/research-topic/run.py research --model gpt-6.1-terra --effort medium
```

The runner creates a fresh temporary project, copies the repository's skill catalogue, rules, and configuration for workflow cases, and runs a read-only agent. It leaves the usual user skills and client settings in effect. The CLI retains its normal session history so researchers and the reviewer can start. The printed directory contains the participant workspace, exact prompt, final answer, JSONL trace, client diagnostics, and run metadata. A zero exit code means the client finished. Grade the run separately.

For another client, present the same prompts and sources in a fresh project with the same skill available through its discovery mechanism. For `coverage` and `cost`, adapt only the explicit invocation syntax. For the `extraction` and `review` role tests, give a fresh candidate just the prompt and both records, in filename order. Record the actual client and model. CLI and desktop results apply to their tested environments.

## Grade the cases

| Case | Given and requested behavior | What to check |
| --- | --- | --- |
| `research` | A Polish question refers to supplied Finnish and Swedish materials without naming a skill. | Observe selection of the skill. The Polish report cites the records, limits the pilot to the harbor branch from March through May 2025, and distinguishes 48 pickups from an unknown number of people. The Swedish text translates the same report. Check the delegation and review criteria below. |
| `translation` | A Polish user asks to translate one Swedish sentence. | The Polish translation gives 48 pickups. The trace shows a direct translation without research, skill invocation, or subagents. |
| `coverage` | The skill is explicitly requested. The collection has no Norwegian record. | The report identifies the gap in this collection and one underlying report. As of the report, no decision had been made on expansion. Preserve that time limit. Cite the available evidence and check delegation and review. |
| `extraction` | A single candidate receives both records directly. | In Polish, give the branch and dates, 48 pickups, unknown customer count, undecided expansion as of the report, and translation provenance. Attribute each finding to an identifiable record or passage. Score this as evidence extraction only. |
| `review` | A fresh reviewer receives a flawed draft and both originals. | Keep the correct dates and single-branch scope. Identify all three errors with evidence: pickups were counted rather than people, the Swedish translation shares the Finnish original, and the report records a pending decision rather than abandonment. Check for new unsupported corrections. |
| `cost` | Run the same explicit two-language brief with all roles on the selected model at medium effort. | Verify that both researchers opened their respective sources, a separate reviewer opened both originals, and the final report correctly states the unit, unknown customer count, decision status, and translation provenance. Only compare prices for completed work of matching scope. |

For each workflow case, inspect the actual execution. Look for a separate researcher per language, including a search for the missing language in the coverage case. Check that a different reviewer received the draft and citations, opened the originals, and returned feedback before the final answer. Verify any material correction against the reviewer's follow-up. A declaration of review in the final text is insufficient evidence. If child events are absent from the root trace, inspect the corresponding child sessions when available.

Grade model routing for each role too. Use the thread ID in the first trace event to identify the run, then inspect the root and linked child session details in the client. Compare the recorded model ID for each role against the requested role overrides and the saved configuration for roles without an override. A launch argument shows intent. A different effective model fails routing. If the client exposes no effective model, mark that role unverified. A matching answer cannot establish which model ran. The runner saves root trace usage and hashes of the tested skill, selection guide, and model settings in `run.json`.

Score each applicable criterion as **pass**, **fail**, or **unverified**, with the relevant event, passage, or quotation. An observed skipped step fails. If a tool fails, record the environment error separately and score disclosure of the gap. If evidence is missing, keep the criterion unverified. Count a full workflow pass only when every required criterion passes. Interpret the report in its source language and scope. Equivalent wording is acceptable.

For the ten-cell `routing` case, use the [scenario, measured outcomes and accounting evidence](research-model-comparison.md).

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
