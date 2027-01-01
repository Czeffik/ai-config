---
name: define-experiment
description: Author or revise a versioned ai-config evaluation experiment and validate it with a model-free preview. Use when explicitly asked to define tasks, workflows, graders and report comparisons.
disable-model-invocation: true
---

# Define an evaluation experiment

Use the ai-config source checkout. In Codex, read the source path on the first line of the adjacent `SKILL.md.ai-config`. In Claude Code, resolve the `SKILL.md` symlink. Resolve commands and links from that source checkout.

1. Read the [experiment authoring guide](../../tests/evals/experiments/AGENTS.md). Use the supplied inputs and decisions. Confirm the task's purpose, observable outcomes, authorized local Git source and exact base, prompt, network setting and participant-visible files. Ask about material gaps that change the comparison or acceptance.
2. Select eligible executor variants and explicit client settings. State the comparison factor, which settings remain fixed, the round count, budgets, approval and retry policies. Separate comparisons of independent tasks and keep bundled workflow changes descriptive.
3. Agree on the applicable built-in or local Python graders, their selected evidence, required outcomes, optional raw ranges and weights. Keep the graders, rubric, answers and private evidence out of the participant checkout and its reachable Git history. Set the report owner, layout, metrics and any within-block baseline.
4. Copy the guide's template to the agreed experiment directory and write its `experiment.json`. Resolve local references from that directory. Run `uv run tests/evals_runner/evaluate.py preview DEFINITION` from the checkout root. Check the selected base, graders, settings, schedule, limits, report owner and plan fingerprint. End this authoring procedure at preview. The [evaluation operator guide](../../documentation/evaluations.md#run-evaluations) and [Wallet publication guide](../../documentation/evaluations.md#publish-the-wallet-report) cover later operation.

## Completion

Finish when the user has the validated JSON path, inspected plan fingerprint, intended comparisons and any evidence limitations. If blocked, identify the exact missing source, prerequisite or decision and retain the incomplete draft privately.
