# CLI workspaces

Use [cliWorkspace](workspace.ts) for an isolated repository, private store and restricted command path. Drive a checkpoint with one process and read it from a new one. Seeded commit observations exercise later recovery only. They cannot establish that a checker ran.

Run the [CLI integration cases](../../integration/cli/) and affected [component flows](../../component/AGENTS.md). Keep SQLite hooks inside the selected child and prove the intended interruption occurred. Close store handles and stop children before disposing the workspace, including on setup failure.

Use [cliChildren](children.ts) with `await using` inside the workspace lifetime. Register `joinCleanup` at entry. Reserve shutdown time for live checks and keep submitter deadlines separate. Run the elapsed-time check in [its own submitter](elapsed-answer.mjs). New built CLI consumers outside the paths in [build.ts](build.ts) must extend the selector used by [Vitest](../../../vitest.config.ts).

The [local decline child](decline-local-plan.mjs) uses a disposable [history workspace](../review-history/AGENTS.md), the actual JDK, built domain and private store. Supply a blank line through stdin. Only the role replies are synthetic. The parent joins the child before disposal.
