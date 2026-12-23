# Working on ai-config

This repository contains shared collaboration obligations, scoped standards, default preferences, and task-specific skills.

- Read `rules/collaboration.md` before working here. Its global installation is separate from this repository's instructions.
- Use English throughout the repository, including prompts, test fixtures, code comments, and published results. Label translations of historical evidence and preserve the original measurement metadata.
- For the shared evaluation commands, grading procedure, and Markdown reports, see [the evaluation guide](documentation/evaluations.md#run-evaluations).
- Keep shared standards and preferences in `rules/` and task procedures in `skills/`. Keep project and company requirements in their own repositories.
- Keep the global collaboration rules short. Load detailed rules only for the current task.
- Skills share the repository's rules. Resolve their relative references against the real skill directory, following symlinks.
- For each implemented skill, describe when to use it and the requested result in the frontmatter. Keep task-specific decisions in `SKILL.md`, link conditional detail where needed and use shared model settings for delegated roles. In the final section, state observable criteria with `Finish when` and explain what to report if blocked.
- Keep installation, update, and removal compatible with built-in macOS Bash and utilities, without installing dependencies. Preserve user files, preview changes by default, and require `--apply` for mutations.
- After changing installation behavior, run `bash tests/test_install.sh`.
- Do not activate global configuration as a side effect of editing this repository.
