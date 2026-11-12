# Personal AI configuration

Shared collaboration obligations, scoped standards, default preferences, and task procedures for Claude Code and Codex. The aim is predictable collaboration and architecture across projects, with enough context to understand why a capability exists and why its interfaces and infrastructure were chosen.

The eight rule files are maintained. `define-task` is the first implemented skill; the other 15 `SKILL.md` files are empty placeholders and are skipped by installation. Previous drafts in [`archive/2026-10-22-drafts/`](archive/2026-10-22-drafts/) are historical reference, not current guidance.

## Structure

```text
ai-config/
├── rules/
│   ├── collaboration.md       # Always-loaded contract, work modes, reading map
│   ├── requirements.md        # Business intent, evidence, and acceptance
│   ├── architecture.md        # Structure, responsibilities, contracts, dependencies
│   ├── clean-code.md          # Implementation clarity, state, and abstractions
│   ├── engineering.md         # Technical mechanisms and delivery practices
│   ├── testing.md             # Test boundaries and verification standards
│   ├── review.md              # Independent assessment and corrections
│   └── documentation.md       # Maintained purpose, design context, and operations
├── skills/
│   ├── define-task/SKILL.md
│   └── ...                    # Other skill directories are placeholders
├── config/agent-tiers.md       # User-defined reviewer tiers and model mappings
├── documentation/            # Requirements and historical decisions
├── install.sh                 # Shared shell implementation and install entry point
├── update.sh                  # Reconcile selected links with the checkout
├── remove.sh                  # Remove selected links owned by this checkout
├── tests/test_install.sh
├── AGENTS.md                  # Instructions for maintaining this repository
├── CLAUDE.md                  # Claude entry point for this repository
└── README.md
```

Repository documents are in English. Keep company requirements and project knowledge in their own repositories, and credentials, session history, and generated memory outside this repository.

The active `rules/` library contains exactly eight files. Clean code combines readability, object-oriented design, functional programming, and design patterns. Architecture keeps shared principles, system design, and application/component boundaries together. The mandatory `domain`, `infrastructure`, and `interfaces` structure also applies to small new scripts. Existing projects are adapted only within the agreed scope. See [architecture](rules/architecture.md) for the rationale and contracts; explicit technology preferences remain defaults.

## What loads when

Only [collaboration](rules/collaboration.md) is installed as an always-loaded global contract. It is the single source for work modes, shared obligations, and the conditional reading map. This map applies to ordinary requests even when skill selection fails. It defines which core sections must be read and which sections depend on the affected responsibilities; navigation links do not recursively load the library.

The initial default is `guided`. Select `mode: direct` or `mode: guided` explicitly for one task. Existing approvals remain valid in both modes; neither mode grants extra permissions or authorizes inventing requirements. Additional modes can be agreed and defined in the same contract without changing each skill. See the [working-mode definitions](rules/collaboration.md#working-mode) for the actual gates and extension rules.

The implemented [define-task skill](skills/define-task/SKILL.md) guides business requirements, architecture, technical decisions, and task definitions. It supports service-level initiative plans and refinement within selected services. Its [task-plan format](skills/define-task/references/task-plan.md) records purpose, dependencies, acceptance, verification, and handoff context. Plans put the agreed stage's business logic and validation with dependency doubles before real integrations. The skill creates planning artifacts; it does not execute tasks or a PoC. See its [agreed requirements](documentation/define-task-requirements.md) and [historical implementation decision](documentation/2026-11-01-define-task-skill.md).

The remaining catalogue is future work, not currently callable functionality:

| Intended task | Placeholder skills |
| --- | --- |
| Plan or implement code and diagnose problems | `plan-implementation`, `implement-change`, `debug-issue` |
| Explore architecture | `explore-architecture` |
| Define or perform verification | `design-test-cases`, `verify-change` |
| Review an artifact or a selected specialist concern | `review-change`, `review-requirements`, `review-architecture`, `review-clean-code`, `review-tests`, `review-engineering` |
| Write documentation, an RFC, or an HLD | `write-documentation`, `write-rfc`, `write-hld` |

Select a procedure by its requested output. Implementing an RFC is implementation work; documenting how to write RFCs is documentation work. Mixed tasks may use successive phases without repeating generic approvals.

Three distinct mechanisms matter:

- **Availability:** installation creates links to rules and implemented skills. A file being available does not mean its body is in the model's context.
- **Loading:** each client discovers its global instructions and skill metadata. Selected skill bodies and relevant shared rules are then read. Skill selection is model-driven and may be imperfect.
- **Enforcement:** instructions guide behavior; they are not executable access controls. This repository has shell lifecycle tests, but no CI or hooks enforcing model compliance. Use actual project tests, CI, and runtime permissions where present; the [testing rules](rules/testing.md) describe required application checks without claiming they already exist in every project.

Codex discovers its global `AGENTS.md` and user skills separately. Claude's repository `CLAUDE.md` uses its supported `@AGENTS.md` import. Ordinary Markdown links and read instructions are not that import mechanism. We do not import the entire library or install it into Claude's automatically loaded rules directory. [Codex instructions](https://learn.chatgpt.com/docs/agent-configuration/agents-md), [Codex skills](https://learn.chatgpt.com/docs/build-skills), [Claude memory](https://code.claude.com/docs/en/memory), [Claude skills](https://code.claude.com/docs/en/skills).

Skill references resolve against the real source directory after following its symlink. Keep the checkout's rules, config, and skills together. Installing a skill alone does not install the global contract or every rule into `~/.ai`; it still reads its required rules from the source package. Removing a rule's installed link does not erase the source or disable references to it. A missing required rule must be reported, not silently ignored.

## Install, update, or remove on macOS

Use the built-in `/bin/bash` and macOS utilities. No Python, Node.js, Homebrew package, or other third-party dependency is needed. The shell interface serves a person managing a local checkout; filesystem symlinks keep one source of truth without a package manager, daemon, or provider integration. This extends the existing shell installer locally; it does not migrate its source architecture.

From this checkout, all three scripts accept the same selection:

```bash
bash install.sh all
bash install.sh skill define-task
bash install.sh rule collaboration
bash update.sh all
bash remove.sh skill define-task
```

These commands only preview the planned operations and conflicts. Add `--apply` to perform the reviewed operation, for example:

```bash
bash install.sh all --apply
bash update.sh all --apply
bash remove.sh rule review --apply
bash remove.sh all --apply
```

Omitting the selection means `all`. `skill NAME` selects both clients' links for that skill; `rule NAME` uses the filename without `.md`. Empty skill placeholders are reported and skipped. An explicitly selected missing source cannot be installed.

| Destination | Source / selection |
| --- | --- |
| `~/.ai/rules/<name>.md` | Individual `rules/<name>.md` links |
| `~/.codex/AGENTS.md` | `rules/collaboration.md`, selected by `all` or `rule collaboration` |
| `~/.claude/CLAUDE.md` | The same collaboration source and selection |
| `~/.agents/skills/<name>` | Implemented skill directory for Codex |
| `~/.claude/skills/<name>` | Implemented skill directory for Claude |
| `~/.ai/config/agent-tiers.md` | Reviewer configuration, selected with `all` or `rule review` |

`~/.ai` is a normal directory so individual rules can be removed independently. A legacy `~/.ai` symlink blocks the operation: deliberately remove only that old link after inspecting it, then preview the new layout. The scripts do not migrate or replace existing user content.

`--home PATH` selects a different user directory. `CODEX_HOME` selects Codex's instruction directory; `--codex-home PATH` overrides it. Codex's user skill directory stays under the selected home at `.agents/skills`. These options also allow isolated testing. Use the same home, Codex directory, and checkout path for later updates or removal.

- **Install** creates missing selected links, accepting already installed links and preserving conflicting paths.
- **Update** reconciles the selection with the current checkout: creates newly available links and removes its own stale links when the corresponding rule or skill was deleted, or a skill became empty. It does not pull Git changes. It can clean a deleted item by name, without needing that source file to remain in the repository.
- **Remove** removes only selected symlinks whose target identifies this checkout. Regular files, foreign links, source files, and unrelated user configuration are preserved. Empty directories may remain.

Ownership is determined from the symlink target, including dangling links; there is no installation database. If the checkout moves, links to the old location are not automatically claimed. Conflicts are checked before mutations, and failed operations attempt to roll back this run's changes, reporting cleanup failures. A non-empty Codex `AGENTS.override.md` blocks installation of the global contract because it would hide it.

Links expose source edits as soon as the files change. Review checkout updates deliberately; start new sessions to reload global instructions. Editing this repository does not run any lifecycle script or activate global configuration. The scripts do not configure models, credentials, permissions, or plugins.

## Verify and use

After an intentional installation, inspect Claude's loaded instructions using `/memory` or `/context` and its skill menu. In Codex, use the skill picker available in the client (for example `/skills` in the CLI). Check actual file reads, resulting artifacts, review activity, and test results; an agent's declaration is only a smoke check.

| Task | Example |
| --- | --- |
| Define tasks in Claude Code | `/define-task Refine the approved initiative for the billing service.` |
| Define tasks in Codex | `$define-task Refine the approved initiative for the billing service.` |
| Implement an already agreed change | `mode: direct. Implement the approved retry plan and run its agreed checks.` |
| Explore an unclear task with both gates | `mode: guided. Help define the new import capability.` |

Announce a skill when using it. Its presence in a menu does not prove that it was used or completed.

## Review and documentation

The [review rules](rules/review.md) retain the existing exception for small mechanical changes. Work requiring independent review uses one independent reviewer across all applicable criteria. Additional specialists require explicit selection. Missing required review remains an unmet completion criterion; self-review does not replace it.

The reviewer uses the existing default tier in [agent-tiers.md](config/agent-tiers.md); explicitly selected specialists use their configured assignments. This is declarative configuration, not installed model routing. Disclose unavailable selections. Editing these workflows does not change the model mappings.

The [documentation rules](rules/documentation.md) prioritize the problem each capability solves, its current purpose, actual consumers and interface/security rationale, and infrastructure choices and tradeoffs. Keep these explanations current in their primary documents. ADRs are proposed selectively for lasting decisions whose rationale needs a separate record; routine edits do not require an ADR or a replacement diary. Preserve historical decisions and distinguish them from current policy.

## Maintain and check

Edit the shared contract for collaboration policy, a detailed rule for its domain standards, and a skill for its trigger or procedure. A project pattern does not automatically become a global rule: [architecture](rules/architecture.md) defines the separate proposal and explicit approval required for that change.

Run checks from the checkout with built-in Bash:

```bash
/bin/bash tests/test_install.sh
```

The checks use temporary homes and fixture checkouts. They cover lifecycle selections, ownership and conflict protection, stale-link cleanup, failures, and relative references. They do not prove client discovery or unconditional model compliance. No live installation is part of these checks.

For another local machine, copy or clone the complete repository and preview installation there. Remote/cloud sessions need their own supported delivery of the package; a local macOS installation does not configure them.

Historical records remain under `documentation/`, including the [documentation and catalogue decision](documentation/2026-11-01-documentation-rules-and-skill-catalog.md) and [define-task decision](documentation/2026-11-01-define-task-skill.md). They describe their original context and verification, with notes pointing to superseding policy.

Client discovery and loading behavior checked against the official documentation linked above on 2026-11-12. The filesystem tests verify our scripts independently of those clients.
