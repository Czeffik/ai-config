# Personal AI configuration

Use the same collaboration rules and task workflows in Codex and Claude Code. The shared rules tell agents when to ask for a decision, what to verify and when to seek independent review. Skills turn those rules into repeatable tasks.

## Use the skills and optional runner

1. From this checkout, preview the procedures and rules with `bash install.sh all`. Follow the [installation guide](documentation/installation.md) to apply them and open a fresh session.
2. In your Git project, invoke `$deliver-task` in Codex or `/deliver-task` in Claude Code with the brief. Agree on the scope, obtain independent plan review and decide whether to authorize implementation. The [delivery guide](documentation/delivery.md) describes the standalone and tracked procedures.
3. For a trusted Git project, [plan and implement a local task](documentation/project-tasks.md). The optional CLI uses your ChatGPT login, runs project checks on this host and leaves a new branch for review.
4. For tracked delivery, use Node 26.15.1 and [build the local runner](documentation/ai-runner.md#build-and-preview-models). Try the disposable draft. A fresh installation can save and inspect it. Approval and execution require a receipt from a [trusted external plan-review integration](documentation/ai-runner.md#independent-plan-review-prerequisite).

![Local delivery workflow. The owner approves an independently reviewed plan. Manual or foreground execution makes isolated assignments, checks exact candidates in offline Docker, obtains independent review and records local commits in the private SQLite checkpoint. The owner reviews the final verified evidence before acceptance.](documentation/diagrams/delivery-workflow.svg)

Edit the [Mermaid source](documentation/diagrams/delivery-workflow.mmd) and [regenerate the SVG](documentation/diagrams/README.md) when the workflow changes.

## Find what you need

- [Install, update or remove](documentation/installation.md) and [troubleshoot installation](documentation/installation.md#troubleshooting).
- [Choose a skill](documentation/contributing.md#skills), [configure models and effort](config/README.md) or [set up optional Codex roles and profiles](clients/README.md).
- [Run a real Codex experiment](documentation/ai-runner.md#run-a-local-java-experiment) on a small Java repository and inspect the diff, tests and usage.
- [Use the delivery CLI](documentation/ai-runner.md) or [recover a run](documentation/runner-recovery.md).
- [Run evaluations and read the results](documentation/evaluations.md).
- [Contribute and run checks](documentation/contributing.md) or read the [shared collaboration rules](rules/collaboration.md).
