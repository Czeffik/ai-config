# Implement one assignment

Resolve links from this file's real directory through symlinks. Read the brief, project instructions and applicable sections of [collaboration](../../../rules/collaboration.md). <!-- runner:start implement-one-assignment -->Inspect the target code and existing edits. Stay within the assigned paths and contract. As a delegated worker, leave further delegation, integration, staging and commits to the coordinator.

1. Add or update [tests](../../../rules/testing.md) at the affected levels. Where useful, confirm a scenario fails for the expected reason first. Implement the smallest complete behavior. Domain assignments declare minimal ports and test real decisions with doubles. Leave production port implementations to adapter assignments.
2. Run focused tests during development, then affected regression and architecture checks. Never weaken a scenario to make it pass.<!-- runner:end implement-one-assignment -->
3. Check the diff for [clarity](../../../rules/clean-code.md). Make intent, effect order and failures visible. Update affected [documentation](../../../rules/documentation.md) with the reason and consequences. Rerun affected checks after edits.

Return the bounded diff or its location, starting revision, changed behavior, commands, results and residual risks, then exit. The coordinator integrates and checks the combined tree and assigns a fresh independent reviewer; do not review your own work or wait for human acceptance. If blocked by a conflict, missing decision or wider scope, report it before changing the contract or editing additional paths.
