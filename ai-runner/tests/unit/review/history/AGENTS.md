# Test local review history

Follow the [review test guide](../AGENTS.md). Use fresh candidates and supplied observations from the [Wallet fixture](wallet-fixture.ts). The fixture's source, assertions and checker are synthetic. The checker reads the seeded balance change and provides a candidate-bound observation in memory. Execution of Java source belongs to adapter integration.

Prove the passing correction, then vary only the evidence needed to expose an unresolved dispute or a new regression. Both original material IDs must be covered independently. The assertion cited for the count dispute stays in the test file when the production line changes.

From `ai-runner`, run `node_modules/.bin/vitest run tests/unit/review/history`.

Use the [snapshot cases](snapshots.test.ts) for path unions, reverts, modes, exact limits and canonical draft references. Use the [continuity cases](continuity.test.ts) for multiple source reports, scoped aliases and a previously resolved obligation that reopens on the third candidate. The [packet cases](packets.test.ts) compare full and targeted projections from the same supplied snapshots and count UTF-8 prompt and schema bytes. The [packet fixture](packet-fixture.ts) loads the existing Wallet example and supplies synthetic checks and role replies. It exercises local packet composition without running Git, Java or a model. The adapter replay measures the observed checks and production prompt sizes separately.

The [plan packet cases](plan-packets.test.ts) retain the rejected draft while a new candidate changes criteria or dependencies. The three-candidate continuity test requires A and B regardless of whether A was resolved earlier or unchanged between the two latest candidates. Changing the review reference, omitting a recheck or replaying an attempt must produce a specific refusal.

The continuity cases also cover a correction that survives another failed assertion. On the final passing check, cite the current source for both obligations. Returning to the original source or changing a saved disposition without evidence cannot supply a verified correction.

The packet cases compare local and fully qualified references to the same existing Wallet class. Both send the complete candidate. The flat and Wallet numeric boundary controls retain their targeted packets and exact hunks. Quoted digits, identifier changes, Unicode preprocessing and structural punctuation widen the review.
