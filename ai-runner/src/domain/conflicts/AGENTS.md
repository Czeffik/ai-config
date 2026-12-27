# Pinned target synchronization

Extend these decisions for target movement, true conflicts and the two-parent update of the task branch. Keep ordinary single-parent commits in `delivery` and Git operations in infrastructure.

Bind the preview to the approved plan, task HEAD and pinned main tip. A clean preview skips the resolver. A true conflict needs the exact packet, completed card chain and available allowance. Never let a new preview erase a pending check or unresolved stage failure. Verify fresh checks and independent review for the resulting HEAD.

In the [sync scenarios](../../../tests/unit/conflicts), vary the pin during review, reverse the observed parents and replay a recorded sync. Assert stale evidence cannot grant a second write.

For a JVM check, seal the verified build context when preparing the attempt. Compare independently observed facts again when reserving and promoting it. Bind an ordinary card attempt to the recipe for its exact origin card ID. A pre-sync attempt uses the observed task parent. A post-sync attempt uses the revalidated sync receipt's commit and ordered parents, with the current preview and pin. For example, a renewed pin can reuse the verified merge commit, but requires a check sealed to the renewed subject. Record an exact superseded result as history and retain a truthful failure. Promote a sync result only with an explicit live confirmation and matching current facts. Exercise these decisions in [JVM check attempts](../../../tests/unit/conflicts/jvm-checks.test.ts).

The [SQLite sync adapter](../../infrastructure/sqlite/sync.ts) currently recomputes settlement without JVM build facts. Before enabling JVM promotion writes, pass fresh Git observations from trusted custody into that recomputation. Compare them to the stored seal and refuse promotion if current observations are missing or disagree.

The [sync gates](sync.ts) read the current JVM plan approval at the independently observed run version. Reserve a check or review only after matching the candidate and the live Git observations against the pin and, for post-sync, the recovered two-parent receipt. The guarded writer compares the verified approval and rechecks Git custody. For example, an unchanged approval observed at a later version cannot authorize a reservation using the earlier snapshot. An unchanged merge under a renewed pin requires a freshly sealed check before review. Exercise both cases in the [JVM sync tests](../../../tests/unit/conflicts/jvm-sync.test.ts).

Review promotion reads the current approval again at the settlement version. An exact replay returns the prior receipt without another write. A retry or conflict recovery reads an old failed check against independent facts for its original checkout. The current pin and retry subject are verified separately, so a failed check survives a repin without granting authority to a different attempt or tree.
