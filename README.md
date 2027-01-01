# Personal AI configuration

Use shared [collaboration rules](rules/collaboration.md) and [skills](documentation/contributing.md#skills) in Codex and Claude Code to plan, implement and review changes. The optional `ai-runner` CLI takes a task from planning to verified local commits.

## Start in an agent session

Follow the [installation guide](documentation/installation.md) and start a fresh session in your project.

- To plan a change and get an independent review, invoke `$deliver-task` in Codex or `/deliver-task` in Claude Code with your brief. [Decide whether to authorize implementation](documentation/delivery.md) after reviewing the plan.
- For an agreed task, use `$implement-change` in Codex or `/implement-change` in Claude Code.

[Model and effort settings](config/README.md) apply to delegated roles. Codex also has optional [roles and profiles](documentation/codex.md) and a separately installed [agent-temp plugin](documentation/codex.md#disposable-agent-files) for disposable files.

## Run a project task

[Build the CLI](documentation/ai-runner.md#build-and-preview-models), then [preview settings in your Git project](documentation/project-tasks.md#start-in-ai-config). Project tasks use your ChatGPT login for model work and run approved checks in offline Docker.

![Preview settings offline. Authorize live planning, then approve the independently reviewed plan. Authorize live execution and trust the project checks. Run offline checks and independent review before each local commit. Inspect the result and accept the verified HEAD.](documentation/diagrams/delivery-workflow.svg)

## Further reading

- [Runner design](documentation/runner-design.md), [role guidance](documentation/project-guidance.md) and [recovery](documentation/runner-recovery.md)
- [Run evaluations](documentation/evaluations.md#run-evaluations), browse the [published results](tests/evals/) or read the [latest Wallet report](tests/evals/experiments/wallet/)
- [Contribute and run checks](documentation/contributing.md#check-a-change), [verify the runner](documentation/ai-runner.md#verify-the-package) or [regenerate the workflow diagram](documentation/diagrams/README.md)
