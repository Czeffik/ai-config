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
