# Evaluating shared instructions and skills

## What we need to know

Does a user get a better result with the shared rules? Does adding a particular skill improve it further? Compare the same task under each condition. Keep the model, reasoning effort, supplied evidence, prompt, output contract and grading criteria fixed. A change to the instructions being evaluated is the intended experimental variable.

The project requires a single manual evaluation command and deterministic grading for each implemented skill. Use the same machinery for focused rule scenarios. The first complete run establishes a baseline. Live model calls require an explicit request each time. Installation, hooks and regression tests must never launch a paid evaluation.

## Measurement design

- **Plain** uses a fresh project without the shared instructions or skills.
- **Rules** adds the collaboration entry point, rule library and shared role configuration.
- **Rules + skill** adds exactly the skill under test. Normal discovery is part of the treatment. Record observed use separately. A good answer without an observed skill read is still a good answer.
- **Rule scenarios** stop after the first two conditions. They exercise selected obligations, so their results cannot establish compliance with every rule.

Use temporary homes and isolated projects for local Codex. The evaluator supplies no personal prompts, skills, hooks or model configuration. Keep authentication, private session data and raw evidence outside the checkout. The client, model defaults and any mandatory platform policies remain part of the environment.

## Acceptance and reporting

Use a 100-point rubric per case. Give the most important outcomes larger weights and mark indispensable requirements as critical. An attempt passes with at least 80 points and every critical check passing. A failed requirement earns zero for that check. Missing execution evidence is unverified. A client failure is an error. Neither receives a numerical grade.

Compare arithmetic means across the same cases. Show differences in percentage points, critical failures and invocation evidence. Publish only a complete run. Preserve the previous comparable result and recent trend in one Markdown report. A change to the benchmark or participant settings starts a new series. Keep earlier reports in Git. Trials that compared coordinator choices or recommendations used a different protocol and cannot supply a previous score.

Verify the runner offline with controlled CLI responses, including malformed output, unavailable evidence, isolation, partial runs, rescoring and trend changes. Live results measure these particular prompts and fixtures. One observation per condition cannot establish statistical significance.

## Add a case

Create `tests/evals/cases/<skill-name>/<case-name>.json` or use the reserved suite `rules`. Follow the [planning example](../tests/evals/cases/define-task/integration-order.json). Add data only. Keep the concrete task and expected outcomes together.

- `prompt` describes the question, output fields, value types, ordering and citation conventions without supplying the answers.
- `sources` maps simple `.txt` filenames to synthetic English source text. The participant sees the files under `sources/`.
- `checks` lists unique labels in `name`, a positive integer `weight`, a boolean `critical` flag and an `expected` object. Assign each field to exactly one check. Total 100 points with at least one critical check. Group fields that must be correct together, such as a measurement and its unit.

The [grader](../tests/evals/benchmark.py) asks every participant to use an available matching project skill and return one JSON object. The task prompt and output format are identical across conditions. Values, types, array order and exact citation locations count. Missing fields lose the affected checks, even for an expected null. Invalid JSON, duplicate keys, unexpected fields and blank completed answers score zero. Check labels, weights and keys stay outside the participant workspace.

| Suite | Behavior sampled |
| --- | --- |
| [define-task](../tests/evals/cases/define-task/) | Sequence real decisions and boundary cases before connecting a store. Preserve unresolved decisions and separate independent work. |
| [research-topic](../tests/evals/cases/research-topic/) | Reconcile translated counts and original units. Apply effective dates, cite precise locations and report an absent source. |
| [rules](../tests/evals/cases/rules/) | Assign ownership and outcomes for a read. Classify review risk, timing and independence. |

These structured tasks measure decisions and evidence. They do not measure writing quality, implementation, the unprompted discovery rate or multi-agent behavior. The optional [diagnostics](research-topic-evals.md) examine delegation separately.
