# Personal AI configuration

Shared collaboration obligations, scoped standards, default preferences, and task procedures for Claude Code and Codex. The aim is predictable collaboration and architecture across projects, with enough context to understand why a capability exists and why its interfaces and infrastructure were chosen.

The eight rule files are maintained. The implemented skills are `define-task` and `research-topic`. The installer skips the 15 empty skill placeholders. Previous drafts in [`archive/2026-10-22-drafts/`](archive/2026-10-22-drafts/) are historical reference, not current guidance.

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
│   ├── research-topic/SKILL.md
│   └── ...                    # Other skill directories are placeholders
├── config/models.json          # Shared defaults, provider model IDs, and per-skill roles
├── config/agent-tiers.md       # How clients resolve those assignments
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

Across projects, a reader should be able to find what starts an operation, what it decides, and where it talks to external systems. A small script can make those roles clear with named functions in one file. Larger applications can use modules or directories. See the [architecture rules](rules/architecture.md#application-and-component-architecture) for dependency direction and examples.

## What loads when

Only [collaboration](rules/collaboration.md) is installed as an always-loaded global contract. It is the single source for work modes, shared obligations, and the conditional reading map. This map applies to ordinary requests even when skill selection fails. It defines which core sections must be read and which sections depend on the affected responsibilities; navigation links do not recursively load the library.

The default is `direct`. A clear request authorizes work within its scope. Use `mode: guided` to work through a solution together and agree on the approach before implementation. [Working modes](rules/collaboration.md#working-mode)

The implemented [define-task skill](skills/define-task/SKILL.md) guides business requirements, architecture, technical decisions, and task definitions. It supports service-level initiative plans and refinement within selected services. Its [task-plan format](skills/define-task/references/task-plan.md) records purpose, dependencies, acceptance, verification, and handoff context. Plans put the agreed stage's business logic and validation with dependency doubles before real integrations. The skill creates planning artifacts; it does not execute tasks or a PoC. See its [agreed requirements](documentation/define-task-requirements.md) and [historical implementation decision](documentation/2026-11-01-define-task-skill.md).

Use [research-topic](skills/research-topic/SKILL.md) when evidence is spread across languages or a research brief needs an independent source check. You can choose the search languages separately from the report language.

### Choosing a model for a skill

Skill authors should measure the cost of completing the task to its acceptance criteria. Test automatic selection, research, and review separately when the roles differ. Compare candidate models on the same materials, check which model actually ran, and include delegated work and retries. Publish the measured scope and limits with the recommendation so users can decide whether it fits their tasks.

In a 20-run comparison on the same two records, five OpenAI models each ran with and without the skill recommendation at low and medium reasoning effort. All 20 reports answered the factual question correctly. Seventeen also met the workflow criteria. Three incorrect researcher assignments by the Luna coordinator consumed $0.06746830 at Standard API rates and 153.26 seconds combined. Luna also delivered the lowest-cost passing report, at $0.01895666. The Git snapshots record the provider, client, observed model and effort, per-role usage, elapsed time and the evidence for each grade. [Results and earlier benchmarks](documentation/research-model-comparison.md) · [Run and grade the comparison on another provider](documentation/research-topic-evals.md#compare-recommendations)

Run `npm run eval` with Node.js 22.18+ to regrade the recorded research tasks locally and write a JSON result file and Markdown cost summary. Use `npm test` for the TypeScript regression tests. Fresh model responses use the same evaluation path with `--live`. [Commands, scenarios and provider setup](documentation/research-topic-evals.md#run-the-local-evaluation)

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

Keep the checkout's rules, config, and skills together. The installer points both global entry points directly at `rules/collaboration.md`. After installing just `rule collaboration`, follow the entry point's symlink to find the linked standards in the same source directory. The review rule links to the reviewer configuration in that checkout. A skill installed on its own resolves its references from its real source directory the same way.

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
| `~/.ai/config/models.json` | Shared model settings, selected with `all` or `rule review` |
| `~/.ai/config/agent-tiers.md` | Model selection guide, selected with `all` or `rule review` |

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
| Research a topic across languages | `$research-topic How do Nordic libraries describe their interlibrary loan services? Search in English, Finnish, Swedish, and Norwegian. Summarize in Polish.` |
| Implement an already agreed change | `mode: direct. Implement the approved retry plan and run its agreed checks.` |
| Work through an open design decision together | `mode: guided. Help define what should happen when an import contains duplicate rows.` |

Announce a skill when using it. Its presence in a menu does not prove that it was used or completed.

## Review and documentation

Use one independent reviewer for consequential changes, including public contract changes and plans with dependencies between executors. A local, reversible change with a conclusive acceptance check can finish with that check. The [review rules](rules/review.md#scope-and-timing) define when review is required and what the reviewer needs.

Edit [models.json](config/models.json) to choose shared defaults, add a provider, or assign a tier to a skill role. The [selection guide](config/agent-tiers.md) explains configured, recommended, and ask modes. Clients use their own launch controls and report unavailable model selections.

The [documentation rules](rules/documentation.md) prioritize the problem each capability solves, its current purpose, actual consumers and interface/security rationale, and infrastructure choices and tradeoffs. Keep these explanations current in their primary documents. ADRs are proposed selectively for lasting decisions whose rationale needs a separate record; routine edits do not require an ADR or a replacement diary. Preserve historical decisions and distinguish them from current policy.

## Maintain and check

Edit the shared contract for collaboration policy, a detailed rule for its domain standards, and a skill for its trigger or procedure. Agree on new modes and changes to the default before updating the contract. To promote a project pattern to a shared standard, follow the [architecture rules](rules/architecture.md#system-architecture).

Run checks from the checkout with built-in Bash:

```bash
/bin/bash tests/test_install.sh
```

The checks use temporary homes and fixture checkouts. They cover lifecycle selections, ownership and conflict protection, stale-link cleanup, failures, and relative references. When changing the package contents, run the suite from a fresh checkout of the commit to verify that Git includes the advertised files.

For another local machine, copy or clone the complete repository and preview installation there. Remote/cloud sessions need their own supported delivery of the package; a local macOS installation does not configure them.

Historical records remain under `documentation/`, including the [documentation and catalogue decision](documentation/2026-11-01-documentation-rules-and-skill-catalog.md) and [define-task decision](documentation/2026-11-01-define-task-skill.md). They describe their original context and verification, with notes pointing to superseding policy.

Client discovery and loading behavior checked against the official documentation linked above on 2026-11-12. The filesystem tests verify our scripts independently of those clients.
