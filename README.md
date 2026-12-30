# Personal AI configuration

Use the same [collaboration rules](rules/collaboration.md) and nine [skills](documentation/contributing.md#skills) in Codex and Claude Code. They help you turn a request into a plan, implement an agreed change and check the result. The optional `ai-runner` CLI can also manage work in a local Git repository.

## Start in an agent session

From the checkout root on macOS, preview the shared installation.

```bash
/bin/bash install.sh all
```

Check the proposed paths under `~/.ai`, `~/.agents/skills`, `~/.codex` and `~/.claude`. Follow the [installation guide](documentation/installation.md#preview-and-apply) to apply, update or remove the package. Start a fresh session in your project.

- To plan a change and get an independent review, invoke `$deliver-task` in Codex or `/deliver-task` in Claude Code with your brief. [Decide whether to authorize implementation](documentation/delivery.md) after reviewing the plan.
- For an agreed task, use `$implement-change` or `/implement-change`. The shared skills work without building the CLI.

[Model and effort settings](config/README.md) apply to delegated roles. Codex also has optional [roles and profiles](documentation/codex.md) and a separately installed [agent-temp plugin](documentation/codex.md#disposable-agent-files) for disposable files.

## Choose a local runner workflow

[Build the CLI and preview models](documentation/ai-runner.md#build-and-preview-models) using the pinned Node version. The three workflows below have separate commands and records.

- **[Project task](documentation/project-tasks.md)** — Use `ai-runner task` in a trusted Git project. It plans with your ChatGPT login and runs approved setup and checks **on your host**. Start with `ai-runner task doctor` to inspect the configuration without starting a model session.
- **[Java experiment](documentation/ai-runner.md#run-a-local-java-experiment)** — Use `ai-runner local` to measure a small Java change with fixed tests in offline Docker. Inspect edits in place or use a [separate task branch](documentation/local-java-branches.md).
- **[Registered delivery](documentation/ai-runner.md#try-a-disposable-draft)** — Save and inspect a draft in private SQLite. Approval requires an external plan review receipt. Execution also needs a trusted runtime. [Set up both separately](documentation/ai-runner.md#prepare-for-live-delivery).

![Project tasks use host checks and produce local commits. Java experiments use offline Docker and leave edits or a branch. Registered delivery requires external review evidence, then offline checks and a handoff receipt.](documentation/diagrams/delivery-workflow.svg)

## Further reading

- [Runner design](documentation/runner-design.md), [registered delivery commands](documentation/ai-runner.md#manual-command-matrix) and [recovery](documentation/runner-recovery.md)
- [Run evaluations](documentation/evaluations.md#run-evaluations) and [compare published results](documentation/evaluations.md#publish-and-inspect-results)
- [Contribute and run checks](documentation/contributing.md#check-a-change), [verify the runner](documentation/ai-runner.md#verify-the-package) or [regenerate the workflow diagram](documentation/diagrams/README.md)
