---
name: review-change
description: Use on explicit request to review a change or recheck a correction. Return independent findings, supporting evidence and gaps. Leave the artifact unchanged.
disable-model-invocation: true
---

# Review a change

Resolve links from each file's real directory through symlinks. Follow [collaboration](../../rules/collaboration.md), [review scope](../../rules/review-scope.md) and the [review criteria](../../rules/review.md). Review only. Leave edits, staging and commits to the author.

## Establish independence

If already assigned as the independent reviewer, perform the review yourself without delegating. Otherwise arrange one independent reviewer across applicable criteria. Add specialists only on explicit user request, with distinct scopes. Use the [shared reviewer settings](../../config/agent-tiers.md) and [model mappings](../../config/models.json). Within `deliver-task`, use the delivery team's resolved reviewer assignment. Pass the selected model and mapped effort and confirm both where observable. Agree on any substitution first.

Give the reviewer the agreed scope, sources, baseline and target, applicable rules, acceptance criteria and check results. Omit the author's reasoning history and suggested verdict. Respect instructions to work alone. If independence is unavailable, identify that gap and distinguish any self-checks from the outstanding review.

## Investigate the change

- Compare the requested revisions or local edits. Trace affected callers, decisions and observable effects. Test a suspected defect against a concrete input, the agreement and the baseline. Check whether surrounding code prevents the trigger or the change exposes an older problem.
- Inspect relevant assertions and run focused checks where permitted. Distinguish reproduced failures, conclusions from inspection and questions needing more evidence. Exclude unrelated existing issues. On a correction, recheck the finding and its consequences on the handoff version.

## Return findings

Lead with distinct findings in severity order. Give the location, trigger, impact, supporting evidence, governing requirement and recommended action. Classify severity and disposition separately using the review criteria. Report preferences as optional. Say explicitly when there are no substantiated findings.

Finish when the requested scope has findings or a clear result and every verification or independence gap is identified. Report the version, checks, review coverage and any remaining decisions. If blocked, state what remains unreviewed and the evidence, access or independent reviewer needed.
