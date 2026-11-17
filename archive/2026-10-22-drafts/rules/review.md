# Independent review

Use this procedure before handing off code changes and substantial architecture recommendations, RFCs, HLDs, or technical documents. Trivial non-code edits and exploratory discussion can use self-review. Respect any task-specific review agreement.

## Review assignment

- Use one independent subagent when delegation is available and permitted. Prefer a fresh context with the task, approved scope, acceptance criteria, current artifact or diff, applicable rules, and relevant source material.
- Ask the reviewer to inspect without modifying files or delegating further. Use a read-only mode where the runtime supports it; a written instruction alone is not a permission boundary.
- Ask for actionable findings with a location, consequence, evidence, and suggested correction. Distinguish defects or unmet requirements from optional improvements.
- For code, inspect business correctness, regressions, single-responsibility methods, appropriate object-oriented and functional design, dependency boundaries, test quality, and scope.
- For designs, inspect requirements coverage, assumptions, alternatives, boundaries, failure paths, and decision status.
- For documentation, inspect factual support, completeness for the intended reader, consistency, and usable examples.

## Model choice

- Prefer a lower-cost review model explicitly designated by the environment when the runtime can select it.
- Do not hardcode or guess model names, availability, or prices. Without a configured selection, use the runtime's default reviewer model and disclose that lower-cost routing was not established.
- Report the model only when the runtime exposes its identity; otherwise state that it is unknown. Do not assume that changing the model also changes its provider.

## Close the review

- Evaluate findings against the evidence. Correct valid issues within the approved scope; ask before a correction materially changes the agreed plan.
- Rerun affected checks and have the reviewer recheck corrections. The review must cover the artifact version being handed off.
- Use an initial review and at most one follow-up by default. Report remaining material issues and incomplete work instead of looping indefinitely.
- If independent review is unavailable or fails, perform self-review and disclose the missing independent check. If independent review is part of the agreed definition of done, keep that item incomplete.
