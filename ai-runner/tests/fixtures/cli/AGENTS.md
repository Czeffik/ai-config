# CLI workspaces

Use [cliWorkspace](workspace.ts) for an isolated repository, private store and restricted command path. Drive a checkpoint with one process and read it from a new one. Seeded commit observations exercise later recovery only. They cannot establish that a checker ran.

Run the [CLI integration cases](../../integration/cli/) and affected [component flows](../../component/AGENTS.md). Keep SQLite hooks inside the selected child and prove the intended interruption occurred. Close store handles and stop children before disposing the workspace, including on setup failure.

Use [cliChildren](children.ts) with `await using` inside the workspace lifetime. Register `joinCleanup` at entry. Reserve shutdown time for live checks and keep submitter deadlines separate. Run the elapsed-time check in [its own submitter](elapsed-answer.mjs). New built CLI consumers outside the paths in [build.ts](build.ts) must extend the selector used by [Vitest](../../../vitest.config.ts).

The [local decline child](decline-local-plan.mjs) uses a disposable [history workspace](../review-history/AGENTS.md), the actual JDK, built domain and private store. Supply a blank line through stdin. Only the role replies are synthetic. The parent joins the child before disposal.

[Local context previews](local-context.ts) share the compiled CLI and isolate each Java checkout, home and temporary directory. The optional distribution fixture adds a worktree to its own disposable Git repository. The test process [effect guard](local-context-guard.mjs) admits only system Git and fails on access to unrelated home settings, account or Docker paths, or any network attempt. It installs no runtime test flags. Verify the fixture through [preview](../../integration/cli/local-context-preview.test.ts) and [source](../../integration/cli/local-context-sources.test.ts) integration cases.

The [dispatch probe](local-context-dispatch.mjs) runs under the same guard. It loads the real built composition and registers a receiver in memory. A module hook exposes the existing later workflow builders only in the probe process, so the supplied implementation and correction inputs need no approval port. Send synthetic answers through the receiver and keep provider observations and receipts out of the fixture. Verify these boundaries with the [dispatch integration case](../../integration/cli/local-context-dispatch.test.ts).
