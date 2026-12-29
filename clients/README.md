# Client configuration

The optional Codex package provides six roles for delegated work and three CLI profiles for development, review, and research. Roles define what a delegated agent is responsible for. Profiles set session defaults within the permissions allowed by the client and project.

From the repository root, preview the role and profile installation.

```bash
bash install.sh codex
```

The `codex` selector manages only these roles and profiles. The separate `all` selector manages shared rules, skills, and model settings. See the [Codex setup guide](../documentation/codex.md) for installation, profile selection, and delegation.

The `cleanup` role uses the [agent-temp procedure](../documentation/codex.md#disposable-agent-files) from this checkout. Install the optional plugin separately for skill discovery and stop hooks.
