# Plan lifecycle

Extend these decisions for the card graph, immutable revisions, planning questions, independent plan review and human approval. Execution blockers belong in `delivery`. Keep digest calculation and persistence behind supplied functions or ports.

Bind a saved revision to its full plan, profile and Git baseline. A requirement change invalidates the current plan. Never carry an old approval to a replacement or reinterpret legacy snapshot bytes using the current encoding.

Use the [plan tests](../../../tests/unit/plans) to reject cycles, stale question generations and self-review before applying a transition. Compare the previous state, revision and event on success and cover a conflicting write.
