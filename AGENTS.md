# Working on ai-config

This repository contains personal, cross-project AI preferences and task-specific skills.

- Read `rules/collaboration.md` before working here. Its global installation is separate from this repository's instructions.
- Write all repository documents, skill instructions, and code comments in English.
- Keep personal working preferences in `rules/` and task procedures in `skills/`. Keep project and company requirements in their own repositories.
- Keep the global collaboration rules short. Load detailed rules only for the current task.
- Skills share the repository's rules. Resolve their relative references against the real skill directory, following symlinks.
- Preserve user files during installation. Preview changes by default and require `--apply` to create links.
- After changing installation behavior, run `bash tests/test_install.sh`.
- Do not activate global configuration as a side effect of editing this repository.
