# Personal AI configuration

Shared collaboration obligations, scoped standards, default preferences, and task procedures for Claude Code and Codex. The aim is predictable collaboration and architecture across projects, with enough context to understand why a capability exists and why its interfaces and infrastructure were chosen.

See [what loads when](#what-loads-when) for available skills and their invocation policies. The installer skips empty skill placeholders.

## Deliver a change

After [installation](#install-update-or-remove-on-macos), start a new session in a target Git project. Try `$deliver-task PROJ-123. <paste the ticket text>` in Codex or `/deliver-task` with the same brief in Claude Code. Replace the example ID and text. The coordinator asks about business rules, validation and architecture, then waits for your explicit approval of the independently reviewed plan. Each writing agent has its own branch and worktree. The coordinator integrates, tests, obtains independent review, resolves findings and makes local commits. Review the final walkthrough before accepting. No merge request is opened.

The [delivery guide](documentation/delivery.md) covers prerequisites, decisions, recovery, isolation and [end-to-end evaluation](documentation/delivery.md#evaluate-the-workflow). This optional workflow uses Git and Bash on the host and a local Docker image with SQLite in a named volume. It runs in your session. Installing the shared package never starts Docker or an agent.

For a terminal quick start, run `./ai-runner --help` in this checkout. See the [CLI guide](documentation/ai-runner.md) for PATH setup, worktrees, status, JSON evidence and the optional interactive `--codex start` command. Use [compare](documentation/ai-runner.md#compare-two-runs) to inspect two runs side by side.

## Structure

```text
ai-config/
├── rules/
│   ├── collaboration.md         # Always-loaded contract, work modes, reading map
│   ├── commits.md               # Atomic changes and commit messages
│   ├── requirements.md          # Business intent, evidence, and acceptance
│   ├── architecture.md          # Shared principles, applications, components and scripts
│   ├── system-architecture.md   # Service boundaries, delivery guarantees and cloud choices
│   ├── architecture-diagrams.md # C4 views and Mermaid rendering checks
│   ├── clean-code.md            # Implementation clarity, state, and abstractions
│   ├── engineering.md           # Technical mechanisms and delivery practices
│   ├── testing.md               # Coverage, scenario structure, architecture and domain tests
│   ├── testing-setup.md         # Shared integration and component test setup
│   ├── testing-adapters.md      # Entry points and external integrations
│   ├── testing-flows.md         # Component, end-to-end, acceptance and smoke tests
│   ├── review-scope.md          # When independent review is needed
│   ├── review.md                # Independent assessment and corrections
│   ├── documentation.md         # Maintained purpose, design context, and operations
│   └── decision-records.md      # ADR examples and historical decisions
├── skills/
│   ├── define-task/SKILL.md
│   ├── deliver-task/          # Coordinator, Git checks and containerized run history
│   ├── design-test-cases/SKILL.md
│   ├── explore-architecture/SKILL.md
│   ├── implement-change/SKILL.md
│   ├── research-topic/SKILL.md
│   ├── review-change/SKILL.md
│   ├── verify-change/SKILL.md
│   └── ...                    # Other skill directories are placeholders
├── clients/codex/             # Optional agents and CLI profiles
├── config/models.json          # Shared defaults, provider model IDs, and per-skill roles
├── config/agent-tiers.md       # How clients resolve those assignments
├── documentation/            # Requirements and historical decisions
├── ai-runner                 # Optional delivery CLI for a target project
├── install.sh                 # Shared shell implementation and install entry point
├── update.sh                  # Reconcile links and agent copies with the checkout
├── remove.sh                  # Remove selected entries owned by this checkout
├── tests/test_install.sh      # Shell installer regression tests
├── tests/evals/               # Evaluation tools and fixtures
├── AGENTS.md                  # Instructions for maintaining this repository
├── CLAUDE.md                  # Claude entry point for this repository
└── README.md
```

Use English for repository content, including test prompts, source fixtures, and published reports. Keep company requirements and project knowledge in their own repositories, and credentials, session history, and generated memory outside this repository.

Across projects, a reader should be able to find what starts an operation, what it decides, and where it talks to external systems. A small script can make those roles clear with named functions in one file. Larger applications can use modules or directories. See the [architecture rules](rules/architecture.md#application-and-component-architecture) for dependency direction and examples.

## Run evaluations

Open the **[latest evaluation report](tests/evals/latest.md)** for the last completed comparison. Each suite mixes short and more complex cases. The implementation suite also includes a combined code and handoff exercise. Skill cases compare plain Codex, shared rules and rules plus one skill. Rule cases compare the first two conditions. See the [case guide](documentation/evaluations.md#interpreting-the-cases) for the decisions each comparison tests.

Run these offline commands from the repository root with [uv](https://docs.astral.sh/uv/getting-started/installation/). The first use may download Python 3.12. The tests use standard-library code and local participant stubs.

```bash
uv run tests/evals/evaluate.py
uv run tests/evals/evaluate.py --plan
uv run python -m unittest discover -s tests/evals
```

The first command displays the latest report. The second validates the case catalog and lists the proposed comparisons. The third runs regression tests.

Exercise the [delivery workflow](documentation/delivery.md#evaluate-the-workflow) with scripted actors and temporary Git repositories using `uv run tests/evals/evaluate.py workflow`. Add `--docker` to test persistence across fresh containers. Neither mode calls a model.

**Paid measurement.** With an authenticated Codex CLI and the measured changes committed, run `uv run tests/evals/evaluate.py --live` only when you want a new measurement. Check the current session count with `--plan` first. A complete run replaces `tests/evals/latest.md` and retains up to six trend points. Review the report before committing it. A selected suite such as `--live --suite define-task` previews results without changing the report.

For an explicit investigation of model assignment, source reads, review or team cost, see [research diagnostics](documentation/research-topic-evals.md). Keep generated diagnostics local. The old experiments and their original measurement metadata remain in Git at `d20d216`.

Preview [model and effort comparisons](documentation/evaluations.md#compare-decision-settings) offline with `uv run tests/evals/evaluate.py matrix --plan --mode quick --jobs 4`. Choose `quick`, `screening` or `full` (default). The matrix runs one case at a time unless you set `--jobs`. It reports progress, ETA, errors and estimated usage. [Inspect or resume an interrupted matrix](documentation/evaluations.md#resume-an-interrupted-matrix) using its private batch directory. Matrix reports leave the published baseline untouched.

Preview [implementation delivery](documentation/evaluations.md#shuttle-booking-project) with `uv run tests/evals/evaluate.py delivery --plan`. Four variants start from a working SQLite project. The grader checks committed code against trusted and hidden tests, preserves the team's work and prepares an independent assessment. To verify the grader alone with a local Python 3.12 Docker image, run `uv run tests/evals/evaluate.py delivery --check-image --image python:3.12-slim`. This uses no models and pulls no images.

Preview a single team on the [Java wallet with ArchUnit](documentation/java-evaluations.md) with `uv run tests/evals/evaluate.py delivery --project java --variant C --effort medium --plan`. The Java grader reports twelve architecture checks alongside functional results. The guide includes offline controls for detecting structural regressions even when all business scenarios pass.

## What loads when

Only [collaboration](rules/collaboration.md) loads globally. Its [reading map](rules/collaboration.md#rules-for-the-task) applies with or without a skill. Follow every matching condition, including those in the selected rules. Reuse sections across phases. Navigation links alone require no extra reads.

For example, a local change to an existing validation rule can use the application, clean code and domain testing sections. Changing how a service acknowledges a message also calls for [system guarantees](rules/system-architecture.md#delivery-and-recovery) and [adapter checks](rules/testing-adapters.md), even if only one service changes. [Diagram guidance](rules/architecture-diagrams.md) applies when the design needs a new or updated view.

The default is `direct`. A clear request authorizes work within its scope. Use `mode: guided` to work through a solution together and agree on the approach before implementation. [Working modes](rules/collaboration.md#working-mode)

The implemented [define-task skill](skills/define-task/SKILL.md) guides business requirements, architecture, technical decisions, and task definitions. It supports service-level initiative plans and refinement within selected services. Its [task-plan format](skills/define-task/references/task-plan.md) records purpose, dependencies, acceptance, verification, and handoff context. Plans put the agreed stage's business logic and validation with dependency doubles before real integrations. The skill creates planning artifacts; it does not execute tasks or a PoC. See its [agreed requirements](documentation/define-task-requirements.md).

Use [implement-change](skills/implement-change/SKILL.md) in a separate request to execute an agreed card, stage or equivalent brief. The coordinator reuses approved contracts, scenarios and reviews, checks prerequisites against the checkout and fills in execution details. Only affected decisions reopen when evidence conflicts or scope is incomplete. Domain work declares ports and verifies the stage with doubles before connecting real adapters. The coordinator reviews each result, verifies it with earlier changes and creates an atomic local commit unless commits are excluded. See the [Codex launch example](documentation/codex.md#implement-a-planned-change).

Use [research-topic](skills/research-topic/SKILL.md) to compare alternatives or answer a question with cited evidence. Unless you specify a team, the coordinator handles narrow questions and briefs that fit in a single short read directly. Independent searches normally get separate researchers with fresh contexts and bounded questions. The coordinator checks the returned passages and follows up on gaps or conflicts. If isolated workers are unavailable, it reports that limitation and can proceed alone unless delegation is required. Languages can define assignments when they separate the evidence. The report language is independent of the search languages.

The [review conditions](rules/review-scope.md) apply, including explicit requests for an independent source check. The report accounts for every question, identifies evidence gaps and labels any blocked required work as partial.

### Explicit requests

Invoke these standalone skills with `$name` in Codex or `/name` in Claude Code. Planning and implementation already use applicable shared rules. Invoke a separate procedure when you want its specific result.

| Skill | Example request |
| --- | --- |
| [deliver-task](skills/deliver-task/SKILL.md) | `$deliver-task Resume PROJ-123` |
| [design-test-cases](skills/design-test-cases/SKILL.md) | `$design-test-cases Map the agreed checkout criteria to scenarios and identify missing coverage. Leave test code unchanged.` |
| [explore-architecture](skills/explore-architecture/SKILL.md) | `$explore-architecture Compare the feed recovery options and document the design and affected diagrams in the project.` |
| [review-change](skills/review-change/SKILL.md) | `$review-change Independently review the pagination patch and report findings without editing files.` |
| [verify-change](skills/verify-change/SKILL.md) | `$verify-change Check the current export patch against the acceptance criteria. Report failures and missing evidence without repairs.` |

### Choosing a model for a skill

For single-agent decisions, we recommend **GPT-6.1 Terra at medium effort** (OpenAI `standard` in [models.json](config/models.json)). With the rules and applicable skill, Terra scored 100/100 across all 28 cases in the [December 2026 matrix](tests/evals/decision-matrix-2026-12-13.md). Low effort also passed every case at a lower estimated cost but averaged 98.57. The test did not measure team costs.

OpenAI roles mapped to `standard`, including the default reviewer, request medium effort where supported. Existing sessions keep their current model. The `recommended` selection mode applies separately to skill teams.

`define-task` normally plans directly. Its optional [planner](skills/define-task/references/plan-one-service.md) drafts one independent service refinement without editing the shared plan. The coordinator stays in the current session. `skills.define-task.roles.planner` follows the shared worker default, currently `inherit`.

For `implement-change`, edit `skills.implement-change.roles` in [models.json](config/models.json). The coordinator requests `frontier`, each implementer requests `lightweight` and independent review follows the shared `reviewer` default. Set `implementer` to `standard` to try a stronger worker, or `coordinator` to `session` to keep the current model. These are configurable preferences. The project has no measured cost recommendation for implementation.

By default, `research-topic` keeps your session as coordinator, uses `lightweight` for bounded evidence collection and uses the shared reviewer tier when review is needed. This is a cost preference. Whether it saves money depends on the work, model rates and corrections. Change `skills.research-topic.roles.researcher` in [models.json](config/models.json) to `standard` for a different tier or `worker` to follow the shared worker default. Other skills keep their own settings. The saved OpenAI research team recommendation is limited to the supplied Finnish and Swedish materials and only applies under the [selection rules](config/agent-tiers.md).

Skill authors should measure the cost of completing the task to its acceptance criteria. Test automatic selection, research, and review separately when the roles differ. Compare candidate models on the same materials, check which model actually ran, and include delegated work and retries. Publish the measured scope and limits with the recommendation so users can decide whether it fits their tasks.

The remaining catalogue is future work, not currently callable functionality:

| Intended task | Placeholder skills |
| --- | --- |
| Plan implementation or diagnose problems | `plan-implementation`, `debug-issue` |
| Review a specialist concern | `review-requirements`, `review-architecture`, `review-clean-code`, `review-tests`, `review-engineering` |
| Write documentation, an RFC, or an HLD | `write-documentation`, `write-rfc`, `write-hld` |

Select a procedure by its requested output. Implementing an RFC is implementation work; documenting how to write RFCs is documentation work. Mixed tasks may use successive phases without repeating generic approvals.

Three distinct mechanisms matter:

- **Availability:** installation creates links to rules and implemented skills. A file being available does not mean its body is in the model's context.
- **Loading:** each client discovers its global instructions and skill metadata. Selected skill bodies and relevant shared rules are then read. Skill selection is model-driven and may be imperfect.
- **Enforcement:** instructions guide behavior; they are not executable access controls. This repository has shell lifecycle tests, but no CI or hooks enforcing model compliance. Use actual project tests, CI, and runtime permissions where present; the [testing rules](rules/testing.md) describe required application checks without claiming they already exist in every project.

Codex discovers its global `AGENTS.md` and user skills separately. Claude's repository `CLAUDE.md` uses its supported `@AGENTS.md` import. Ordinary Markdown links and read instructions are not that import mechanism. We do not import the entire library or install it into Claude's automatically loaded rules directory. [Codex instructions](https://learn.chatgpt.com/docs/agent-configuration/agents-md), [Codex skills](https://learn.chatgpt.com/docs/build-skills), [Claude memory](https://code.claude.com/docs/en/memory), [Claude skills](https://code.claude.com/docs/en/skills).

Keep the checkout's rules, config, and skills together. The installer points both global entry points directly at `rules/collaboration.md`. After installing just `rule collaboration`, follow the entry point's symlink to find the linked standards in the same source directory. The review rule links to the reviewer configuration in that checkout. A skill installed on its own resolves its references from its real source directory the same way.

## Install, update, or remove on macOS

Use the built-in `/bin/bash` and macOS utilities. No Python, Node.js, Homebrew package, or other third-party dependency is needed.

The default `all` selection manages the shared package. Preview the optional [Codex agents and CLI profiles](documentation/codex.md) separately with `bash install.sh codex`. For an existing Codex installation, preview `bash update.sh codex` and use `bash update.sh codex --apply` to migrate agent links to managed regular files or refresh unchanged copies. Profiles stay linked. Skill policies travel with the shared skill directories.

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

For the shared package, the following rules apply.

- **Install** creates missing selected links, accepting already installed links and preserving conflicting paths.
- **Update** reconciles the selection with the current checkout: creates newly available links and removes its own stale links when the corresponding rule or skill was deleted, or a skill became empty. It does not pull Git changes. It can clean a deleted item by name, without needing that source file to remain in the repository.
- **Remove** removes only selected symlinks whose target identifies this checkout. Regular files, foreign links, source files, and unrelated user configuration are preserved. Empty directories may remain.

Link ownership follows the exact symlink target, including dangling links. [Codex agent copies](documentation/codex.md#install-or-remove-the-optional-package) use the recorded source path and content checksum. After a checkout moves, the scripts leave entries from the old location alone. Conflicts are checked before mutations, and failed operations attempt to roll back this run's changes, reporting cleanup failures. A non-empty Codex `AGENTS.override.md` blocks installation of the global contract because it would hide it.

Links expose source edits as soon as the files change. Review checkout updates deliberately; start new sessions to reload global instructions. Editing this repository does not run any lifecycle script or activate global configuration. The scripts leave credentials, plugins and the user’s main configuration untouched. Selecting a Codex profile sets defaults for that session.

## Verify and use

After an intentional installation, inspect Claude's loaded instructions using `/memory` or `/context` and its skill menu. In Codex, use the skill picker available in the client (for example `/skills` in the CLI). Check actual file reads, resulting artifacts, review activity, and test results; an agent's declaration is only a smoke check.

| Task | Example |
| --- | --- |
| Define tasks in Claude Code | `/define-task Refine the approved initiative for the billing service.` |
| Define tasks in Codex | `$define-task Refine the approved initiative for the billing service.` |
| Investigate independent topics | `$research-topic Compare the export formats and retention policies of these two products using their official manuals. Cite the evidence for each finding.` |
| Research a topic across languages | `$research-topic How do Nordic libraries describe their interlibrary loan services? Search in English, Finnish, Swedish, and Norwegian. Summarize in English.` |
| Implement one approved card in Codex | `$implement-change Implement the retry card in documentation/checkout/plan.md. Leave the circuit breaker for later.` |
| Implement a stage in Claude Code | `/implement-change Implement stage one of documentation/checkout/plan.md.` |
| Work through an open design decision together | `mode: guided. Help define what should happen when an import contains duplicate rows.` |

Announce a skill when using it. Its presence in a menu does not prove that it was used or completed.

## Review and documentation

Use one independent reviewer for consequential changes, including public contract changes and plans with dependencies between executors. A local, reversible change with a conclusive acceptance check can finish with that check. Check [scope and timing](rules/review-scope.md) first. Use the [review criteria](rules/review.md) when independent review applies.

Edit [models.json](config/models.json) to choose shared defaults, add a provider, or assign a tier to a skill role. The [selection guide](config/agent-tiers.md) explains configured, recommended, and ask modes. Clients use their own launch controls and report unavailable model selections.

The [documentation rules](rules/documentation.md) prioritize the problem each capability solves, its current purpose, actual consumers and interface/security rationale, and infrastructure choices and tradeoffs. Keep these explanations current in their primary documents. [ADRs](rules/decision-records.md) are proposed selectively for lasting decisions whose rationale needs a separate record. Routine edits do not require an ADR or a replacement diary. Preserve historical decisions and distinguish them from current policy.

## Maintain and check

Edit the shared contract for collaboration policy, a detailed rule for its domain standards, and a skill for its trigger or procedure. Agree on new modes and changes to the default before updating the contract. To promote a project pattern to a shared standard, follow the [shared requirements](rules/requirements.md#shared-requirements).

Run checks from the checkout with built-in Bash:

```bash
/bin/bash tests/test_install.sh
```

The checks use temporary homes and fixture checkouts. They cover lifecycle selections, ownership and conflict protection, stale-link cleanup, failures and relative references. They also check for `Finish when` and a blocked outcome in each implemented skill's final section. Review the substance of these criteria against the intended task. When changing the package contents, run the suite from a fresh checkout of the commit to verify that Git includes the advertised files.

For another local machine, copy or clone the complete repository and preview installation there. Remote/cloud sessions need their own supported delivery of the package; a local macOS installation does not configure them.

Current guidance lives in the [documentation rules](rules/documentation.md) and the [define-task requirements](documentation/define-task-requirements.md).

Client discovery and loading behavior checked against the official documentation linked above on 2026-11-12. The filesystem tests verify our scripts independently of those clients.
