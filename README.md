# Personal AI configuration

> **Work in progress:** Collaboration and requirements have content. Architecture,
> clean code, engineering, testing, review, and documentation now capture
> the agreed preferences. All skills remain empty placeholders.
> Empty `SKILL.md` files are not usable skills. Previous content is preserved in
> [`archive/2026-10-22-drafts/`](archive/2026-10-22-drafts/) as historical reference,
> not current guidance. The installation and usage sections below describe the
> previous draft setup. Do not install this scaffold yet: the current installer
> also links empty skill directories.

Personal working preferences and task-specific skills shared by Claude Code and Codex.

The global rules describe how to collaborate with me. Skills select detailed guidance for the current task. Each project's `AGENTS.md` continues to describe that project's requirements, architecture, and commands.

## Structure

```text
ai-config/
├── rules/
│   ├── collaboration.md       # Global: agreement, scope, communication, completion
│   ├── requirements.md        # Business intent, evidence, and acceptance criteria
│   ├── architecture.md        # System and component boundaries and dependencies
│   ├── clean-code.md          # Readability, responsibilities, state, and abstractions
│   ├── engineering.md         # Implementation and delivery practices
│   ├── testing.md             # Test design and verification expectations
│   ├── review.md              # Independent review and corrections
│   └── documentation.md       # Factual, usable writing
├── skills/
│   ├── define-task/SKILL.md
│   ├── plan-implementation/SKILL.md
│   ├── explore-architecture/SKILL.md
│   ├── implement-change/SKILL.md
│   ├── debug-issue/SKILL.md
│   ├── design-test-cases/SKILL.md
│   ├── verify-change/SKILL.md
│   ├── review-change/SKILL.md
│   ├── review-requirements/SKILL.md
│   ├── review-architecture/SKILL.md
│   ├── review-clean-code/SKILL.md
│   ├── review-tests/SKILL.md
│   ├── review-engineering/SKILL.md
│   ├── write-documentation/SKILL.md
│   ├── write-rfc/SKILL.md
│   └── write-hld/SKILL.md
├── config/
│   └── agent-tiers.md         # Shared reviewer tiers and provider model mappings
├── documentation/            # Concise implementation decision records
├── install.sh
├── tests/test_install.sh
├── AGENTS.md                  # Instructions for maintaining this repository
├── CLAUDE.md                  # Claude entry point for this repository
└── README.md
```

All repository documents are in English. Keep company requirements and project knowledge in their own repositories. Keep credentials, session history, and generated memory outside this repository.

The active `rules/` library contains exactly these eight files. `clean-code.md`
combines readability, object-oriented design, functional programming, and design
patterns so their tradeoffs can be assessed together. `architecture.md` covers
relationships between meaningful parts of the solution, with shared principles
and separate system and application/component sections; `clean-code.md` covers implementation
inside those parts. Load guidance relevant to the task, without turning a local
change into a system redesign. Architecture can be split later if its two levels
grow enough to justify independent loading.

## What loads when

Only `rules/collaboration.md` is installed as always-loaded global instructions. The tools discover the skills by their names and descriptions; the selected skill then tells the agent which rule files to read.

| Task | Skill | Detailed rules |
| --- | --- | --- |
| Implement a feature, fix a bug, refactor code | `implement-change` | Engineering; review before handoff; documentation for substantial writing |
| Write a README, guide, or runbook | `write-documentation` | Documentation; review for substantial documents |
| Discuss architecture and compare options | `explore-architecture` | Architecture; review for substantial recommendations |
| Propose a change and seek a decision | `write-rfc` | Architecture, documentation, review |
| Describe a solution at a high level | `write-hld` | Architecture, documentation, review |

Selection follows the requested output. Implementing an RFC is an implementation task; documenting how to write RFCs is a documentation task. Mixed tasks can use several skills in successive phases.

The `rules/` folder is a shared library, not an automatically discovered rules directory. The global entry point and skills explicitly instruct the agent to read it. Native skill selection is model-driven and can be imperfect; explicit invocation is available.

Skill references are relative to their real source directories. After installation, resolve the skill directory symlink before following `../../rules/...`. The entire package is also available through `~/.ai`. Install or copy the rules and skills together.

## Install locally

Requires Bash 3.2 or later, standard system utilities, and filesystem symlink support. Intended for local macOS and Linux sessions.

From the checkout:

```bash
bash install.sh
```

This previews the links and reports conflicts without writing anything. To activate the configuration after reviewing the preview:

```bash
bash install.sh --apply
```

The installer creates:

| Destination | Source |
| --- | --- |
| `~/.ai` | This checkout |
| `~/.codex/AGENTS.md` | `rules/collaboration.md` |
| `~/.claude/CLAUDE.md` | `rules/collaboration.md` |
| `~/.agents/skills/<name>` | Each skill directory, for Codex |
| `~/.claude/skills/<name>` | Each skill directory, for Claude Code |

It honors `CODEX_HOME` for Codex's instruction directory. `--codex-home PATH` overrides that location; `--home PATH` selects a different user directory. Codex's user skill directory remains `<home>/.agents/skills`.

Existing files, directories, and links are preserved. An existing link to the intended source is accepted. Any conflicting destination or non-empty Codex `AGENTS.override.md` blocks the whole installation before writes. If a write later fails, the installer attempts to remove all links created by that run and reports any cleanup failures. Empty directories may remain.

If you used the earlier setup linking global files to the root `AGENTS.md`, the installer reports those links as conflicts. Inspect and deliberately remove only the old links you intend to replace, preserving any custom preferences, then run the preview again. The new global source is `rules/collaboration.md`.

The installer does not edit project files or configure models, providers, credentials, permissions, or plugins.

## Verify and use

Start new sessions after installation. In Claude Code, inspect loaded instructions with `/memory` or `/context` and look for the skills in the `/` menu. In Codex CLI, inspect `/skills`; in other clients, use their skill picker.

Ask the agent which collaboration preferences apply and which skill it would use for a task. Its declaration is a smoke check; inspect skill reads, review activity, and actual verification results when confidence matters.

Explicit examples:

| Claude Code | Codex CLI or IDE |
| --- | --- |
| `/implement-change Add retry handling; propose a plan first.` | `$implement-change Add retry handling; propose a plan first.` |
| `/explore-architecture Compare these integration options.` | `$explore-architecture Compare these integration options.` |
| `/write-documentation Update the deployment guide.` | `$write-documentation Update the deployment guide.` |
| `/write-rfc Propose a change to event delivery.` | `$write-rfc Propose a change to event delivery.` |
| `/write-hld Describe the agreed order-processing solution.` | `$write-hld Describe the agreed order-processing solution.` |

Agents should announce the selected skill when reading it. Availability in a menu does not prove that a skill was used or all its steps were completed.

## Review and models

The [review rules](rules/review.md) distinguish small mechanical changes, verified by build and tests, from work requiring independent review. New functionality receives four separate reviews after implementation: architecture, clean code, testing, and engineering. Requirements and consequential designs receive earlier review against the business agreement. Corrections receive targeted re-review, without a fixed round limit.

This is a behavioral workflow, not a hook or enforced CI gate. When delegation is unavailable, the agent must disclose self-review and any unmet definition-of-done requirement.

Reviewer roles use user-defined tiers and provider mappings from [agent-tiers.md](config/agent-tiers.md). This is a shared declarative configuration for agents to consult, not an installed provider-routing implementation. Actual selection depends on the capabilities available in the execution environment; selection limitations must be disclosed.

## Maintain

Implementation decisions are recorded under `documentation/`; see the [documentation rules and skill catalog decision](documentation/2026-11-01-documentation-rules-and-skill-catalog.md).

- Edit `rules/collaboration.md` for preferences that apply across tasks.
- Edit a detailed rule for quality expectations; edit a skill for its trigger or procedure.
- Keep the global instructions short and avoid loading unrelated guidance.
- Links follow the checkout. Review updates before starting new sessions. Rerun the installer when adding a skill.
- On another machine, clone the repository and repeat installation. Remote and cloud sessions need a copy or supported delivery of the complete package.

Run the installer checks in temporary directories:

```bash
bash tests/test_install.sh
```

These checks cover installation behavior and shared-reference resolution. They do not prove that either client will always select the right skill or follow every instruction.

## References

Behavior checked against official documentation on 2026-10-20:

- [Codex: global and project instructions](https://learn.chatgpt.com/docs/agent-configuration/agents-md)
- [Codex: skill discovery and symlinked directories](https://learn.chatgpt.com/docs/build-skills)
- [Claude Code: instruction files and imports](https://code.claude.com/docs/en/memory)
- [Claude Code: skills and discovery](https://code.claude.com/docs/en/skills)
- [Codex: subagent settings and limitations](https://learn.chatgpt.com/docs/agent-configuration/subagents)
- [Claude Code: subagent configuration](https://code.claude.com/docs/en/sub-agents)
