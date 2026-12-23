# Personal AI configuration

Use the same collaboration rules and task workflows in Codex and Claude Code. The shared rules tell agents when to ask for a decision, what to verify and when to seek independent review. Skills turn those rules into repeatable tasks.

## Try a delivery workflow

Use a Git project, a local Docker engine and the `python:3.12-slim` image. [Delivery prerequisites](documentation/delivery.md#start-a-session)

1. Preview the shared package with `bash install.sh all` from this checkout. Follow the [installation guide](documentation/installation.md) to apply it and start a fresh session in your Git project.
2. In Codex, enter `$deliver-task PROJ-123 Allow partial refunds while preserving audit history`. In Claude Code, use `/deliver-task` with the same brief. Replace the example with your ticket and requirements.
3. Settle open decisions with the coordinator, approve the independently reviewed plan and review the tested local change before accepting it. [Delivery guide](documentation/delivery.md)

```mermaid
flowchart TD
    brief["Your brief and decisions"] --> plan["Coordinator drafts the plan"]
    models["Shared model settings"] -->|Role assignments| plan
    plan --> review["Independent plan review"] --> approval["You approve the plan"]
    approval --> work["Workers edit in separate Git worktrees"]
    work --> check["Coordinator integrates and tests"]
    check --> code["Independent code review"] --> commit["Local commits and walkthrough"]
    commit --> acceptance["You accept or request changes"]
    plan -.->|Coordinator records progress throughout| state["Docker keeps run history in SQLite"]
```

## Find what you need

- [Install, update or remove](documentation/installation.md) and [troubleshoot installation](documentation/installation.md#troubleshooting).
- [Choose a skill](documentation/contributing.md#skills), [configure models and effort](config/README.md) or [set up optional Codex roles and profiles](clients/README.md).
- [Use the delivery CLI](documentation/ai-runner.md) or [troubleshoot a run](documentation/ai-runner.md#troubleshooting).
- [Run evaluations and read the results](documentation/evaluations.md).
- [Contribute and run checks](documentation/contributing.md) or read the [shared collaboration rules](rules/collaboration.md).
