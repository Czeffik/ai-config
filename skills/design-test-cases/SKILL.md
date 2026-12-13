---
name: design-test-cases
disable-model-invocation: true
description: Use when the requested result is a set of test scenarios, a mapping to acceptance criteria and an account of coverage gaps. Stop before writing or running tests.
---

# Design test cases

Resolve links from each file's real directory through symlinks. Follow [collaboration](../../rules/collaboration.md) and its reading map in the target project.

## Establish expected behavior

Start from the requested scope and [agreed criteria](../../rules/requirements.md). Reuse accepted scenarios and verification plans. Inspect relevant tests and fixtures to see which paths and assertions already exist. Keep observed behavior separate from the agreement. If a missing decision changes an expected result, show a concrete example and ask about that decision. Continue with independent cases.

## Specify scenarios

- For each criterion, identify inputs or states that change the outcome or effects. Include boundaries, rejections, failures, repeats and interactions where relevant. Choose values that expose plausible errors. For example, to test per-item rounding, choose amounts for which rounding the total would give a different result.
- Give each case a starting state, concrete input, action or sequence, expected result and observable effects. Include what must stay unchanged. Specify counts, order or timing when the agreement depends on them.
- Choose the [test level](../../rules/testing.md) that exercises each claim. Name the real behavior, permitted doubles, fixtures and observations needed to distinguish success from failure. A scripted response can check a caller's mapping while leaving the underlying decision untested.

## Hand off the cases

Map each criterion to its source, existing checks, proposed scenarios and remaining gaps. Credit an existing check only for behavior it exercises and asserts. Distinguish missing coverage from missing test data or an unresolved requirement. Leave implementation and execution outside this task.

Finish when every in-scope criterion has concrete cases or an explicit gap and another person can tell how to observe the expected results. Report uncovered behavior, assumptions and applicable review results. If blocked, identify the affected cases and the decision, source or fixture needed to complete them.
