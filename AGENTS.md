# Working on ai-config

Read [collaboration](rules/collaboration.md) and follow its reading map before working here. The global installation is separate from these project instructions.

Use English throughout the repository, including prompts, test fixtures, comments and published results. Label translations of historical evidence and preserve the original measurement metadata. Editing the checkout must never activate global configuration.

Use the guidance for the area you change.

- [Skills](skills/AGENTS.md) for task procedures and invocation.
- [Rules](rules/AGENTS.md) for shared obligations, standards and preferences.
- [Tests](tests/AGENTS.md) and the [evaluation guide](documentation/evaluations.md#run-evaluations) for checks, grading and published results.
- [Clients](clients/AGENTS.md) for client-specific packaging.
- [Config](config/AGENTS.md) for shared model settings.
- [Installer](install/AGENTS.md) for install, update and removal.
- [Documentation](documentation/AGENTS.md) for contributor and user guides.
- [Runner](ai-runner/AGENTS.md) for the optional application.

The optional application starts at `bin/ai-runner`. See the [build and operator guide](documentation/ai-runner.md), [runner design](documentation/runner-design.md) and [legacy recovery](documentation/runner-recovery.md#keep-legacy-runs-on-the-pinned-launcher). The installer publishes procedures and rules independently of the application.
