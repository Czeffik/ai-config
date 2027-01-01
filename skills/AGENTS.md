# Maintain skills

A skill packages a task procedure under `skills/<name>/`. In `SKILL.md`, set `name` and describe when to use the skill and what result it delivers. Put task-specific decisions in the body and link conditional details under `references/`. Use the shared [rules](../rules/collaboration.md) and [model settings](../config/agent-tiers.md) for delegated roles. Resolve links from the real source file through symlinks.

Align explicit or automatic invocation across the Claude Code frontmatter and Codex `agents/openai.yaml`. Keep dependencies explicit and check that required runtime files are in the [installer's published inventory](../documentation/installation.md#shared-destinations). Keep maintainer guidance in `AGENTS.md` and out of runtime reading instructions.

Close the procedure with observable criteria starting with `Finish when`. Explain what work remains and what decision, access or evidence is needed if blocked.

- Good changes make a trigger and deliverable more specific, and link a conditional reference for the relevant case.
- Bad changes hide a required dependency in maintainer guidance or let a check-only skill change project files.
- From the checkout root, run `bash tests/test_install.sh` for changes to skill entry points or runtime contents. Define requested skill comparisons as experiments using the [evaluation guide](../documentation/evaluations.md#run-evaluations).
