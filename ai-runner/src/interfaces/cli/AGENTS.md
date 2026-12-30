# Local CLI

Follow the [interface rules](../AGENTS.md). Add verbs and flags in [cli.ts](cli.ts). Keep the synopsis, help, [operator guide](../../../../documentation/ai-runner.md) and [dispatch](../../infrastructure/config/main.ts) aligned. Reject unknown operations before accessing the account, Git or a store.

Check arguments, duplicate flags, exit codes and error categories in [CLI contracts](../../../tests/contracts/cli.test.ts). Check JSON, text and denied effects through the [local launcher tests](../../../tests/integration/cli/).

## Project tasks

[Task commands](project.ts) are local operator actions. Keep structured output on stdout and progress on stderr. A scripted request must never answer an interactive question implicitly. Check plan and execution consent separately in [the CLI contracts](../../../tests/contracts/project-cli.test.ts). For example, a plan may use `--live` alone. Execution also needs `--trust-project` to run approved commands in disposable offline containers. A missing containment prerequisite must stop the run.
