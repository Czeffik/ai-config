# Client configuration

The optional Codex package provides five roles for delegated work and three CLI profiles for development, review, and research. Roles define what a delegated agent is responsible for. Profiles set session defaults within the permissions allowed by the client and project.

From the repository root, preview the role and profile installation.

```bash
bash install.sh codex
```

The `codex` selector manages only these roles and profiles. The separate `all` selector manages shared rules, skills, and model settings. See the [Codex setup guide](../documentation/codex.md) for installation, profile selection, and delegation.

For temporary builds and test snapshots, the [agent-temp plugin](../documentation/codex.md#disposable-agent-files) offers per-agent cleanup through a separate local marketplace. It is opt-in.
