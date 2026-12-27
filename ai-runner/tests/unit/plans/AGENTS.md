# Planning decisions

Cover canonical bytes, dependency graphs, review, approval and atomic transition intents using the [unit guide](../AGENTS.md). Keep snapshot inputs explicit and compare against known bytes. Run real storage checks in integration.

For a store conflict supply an eligible approved revision and make the verification port return a conflict. Check the exact proof identifiers, one call and the rejection reason. An empty command exercises early validation and should make no call.

Create each history and port with its own call log. Preserve prior revisions for replan assertions, then discard that history.
