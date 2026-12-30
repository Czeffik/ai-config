# Assembled project tasks

Use the [project fixture](../../fixtures/project-cli.ts) with fresh Git state and scripted answers. The [task lifecycle](project-task.test.ts) checks delegated execution and exact acceptance. [Recovery](project-recovery.test.ts) checks interruptions and pinned guidance through CLI restarts. The [Orders terminal flow](project-terminal.test.ts) checks the real approval prompt, actual role submissions, the failed command and corrected probe, and the resulting commit in one private scenario. These files can run in parallel. A zero exit or model assertion alone cannot establish that the exact commit was verified.

Follow the [component instructions](../AGENTS.md) for the real Docker run. Keep interruption hooks local to the fixture and inspect pending effects from a new process. Wait for all processes to exit before disposal.
