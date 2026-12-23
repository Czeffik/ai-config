# Maintain client settings

- Keep Codex role contracts in `codex/agents/` and CLI session defaults in `codex/profiles/`. Follow the [role and profile guide](../documentation/codex.md).
- A good role edit clarifies the worker's responsibility and points to the shared procedure. Avoid embedding model IDs in roles or copying a skill's procedure into a role file. Resolve assignments through the [shared selection guide](../config/agent-tiers.md).
- From the checkout root, run `bash tests/test_install.sh` in its disposable homes. Check role copies and ownership receipts, profile links and preservation of personal files. Update the Codex guide when role behavior, profile defaults or installation steps change.
