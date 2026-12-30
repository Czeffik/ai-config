# Personal AI configuration

Use the same [collaboration rules](rules/collaboration.md) and ten [skills](documentation/contributing.md#skills) in Codex and Claude Code. They help you turn a request into a plan, implement an agreed change and check the result. The optional `ai-runner` CLI can also manage work in a local Git repository.

## Start in an agent session

From the checkout root on macOS, preview the shared installation.

```bash
/bin/bash install.sh all
```

Check the proposed paths under `~/.ai`, `~/.agents/skills`, `~/.codex` and `~/.claude`. Follow the [installation guide](documentation/installation.md#preview-and-apply) to apply, update or remove the package. Start a fresh session in your project.

- To plan a change and get an independent review, invoke `$deliver-task` in Codex or `/deliver-task` in Claude Code with your brief. [Decide whether to authorize implementation](documentation/delivery.md) after reviewing the plan.
- For an agreed task, use `$implement-change` or `/implement-change`. The shared skills work without building the CLI.

[Model and effort settings](config/README.md) apply to delegated roles. Codex also has optional [roles and profiles](documentation/codex.md) and a separately installed [agent-temp plugin](documentation/codex.md#disposable-agent-files) for disposable files.

## Run a project task

[Build the CLI and preview models](documentation/ai-runner.md#build-and-preview-models) using the pinned Node version. In a trusted Git project, start with `ai-runner task preview --recipe` to inspect settings offline. [Project tasks](documentation/project-tasks.md) use your ChatGPT login for model work and run approved checks in offline Docker. Preserve [older runs with their original launchers](documentation/runner-recovery.md).

![Preview the recipe, review and approve the plan, verify changes in offline Docker, then inspect the local commits before accepting the exact HEAD.](documentation/diagrams/delivery-workflow.svg)

## Further reading

- [Runner design](documentation/runner-design.md), [role guidance](documentation/project-guidance.md) and [recovery](documentation/runner-recovery.md)
- [Run evaluations](documentation/evaluations.md#run-evaluations) and [compare published results](documentation/evaluations.md#publish-and-inspect-results)
- [Contribute and run checks](documentation/contributing.md#check-a-change), [verify the runner](documentation/ai-runner.md#verify-the-package) or [regenerate the workflow diagram](documentation/diagrams/README.md)
