---
name: verify-change
disable-model-invocation: true
description: Use when asked to verify an existing change through scoped checks or supplied results. Report evidence for each requested outcome, failures and gaps. Fixes require a separate request.
---

# Verify a change

Resolve links from each file's real directory through symlinks. Follow [collaboration](../../rules/collaboration.md) and its reading map in the target project. Preserve the work under test. Leave code, tests, configuration and expected results unchanged.

## Identify the target and checks

Identify the requested change, version, relevant local edits and environment. Reuse agreed criteria, verification plans and project commands. Select [checks](../../rules/testing.md) that exercise the affected behavior, including required regressions and boundary checks. Match earlier evidence to the actual target, configuration, inputs and assertions. Distinguish supplied results from checks run here.

## Collect evidence

- For an evidence-only request, assess the supplied records. Otherwise run the authorized checks. Inspect their effects first, including setup and cleanup. Isolate temporary fixtures and protect shared data. In production use only explicitly selected smoke checks that cannot affect users or their data.
- Confirm which cases actually ran and what they observed. Check for skipped cases, empty selections and unexpected side effects even after a successful command. A result on a substitute dependency supports only the behavior it exercises.
- Preserve failures and conflicting results across retries. Repeat only when safe and useful to resolve uncertainty. Compare against a baseline under equivalent conditions before attributing a failure to the change. Continue independent checks when others are blocked.

## Report the result

For each criterion, compare expected and observed behavior. Cite the command or evidence source, tested version and environment. Separate confirmed failures from inconclusive checks and checks that could not run. Include enough detail to reproduce a failure without exposing sensitive data. Leave corrections for a separate request.

Finish when every requested outcome and required check has a result or an explicit gap. State what passed, what failed and what remains unverified. If blocked, name the affected checks, missing access, decision or prerequisite and the next safe verification step.
