# CLI workspaces

Use the [project fixture](../project-cli.ts) with fresh Git state and a private home for each case. [Global setup](project-repository.ts) prepares the initial Git checkout once per run and removes it after the workers finish. Each fixture copies the whole checkout, including its Git objects, configuration and refs, before writing any scenario data. Add new consumer paths to the setup selector and run them alone as well as with other workers. The [retired command fixture](retired.ts) denies process, SQLite and network access. Compare the filesystem before and after each refusal. A nonzero exit alone could hide a side effect.

Use [joinCleanup](children.ts) when timeout cancellation must wait for terminal cleanup. Register it at entry and close it after all children stop. Run the [CLI integration cases](../../integration/cli/) and [component flows](../../component/AGENTS.md) against the [shared build](build.ts).
