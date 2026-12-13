# Personal AI configuration

Shared collaboration obligations, scoped standards, default preferences, and task procedures for Claude Code and Codex. The aim is predictable collaboration and architecture across projects, with enough context to understand why a capability exists and why its interfaces and infrastructure were chosen.

The implemented skills are `define-task` and `research-topic`. The installer skips the 15 empty skill placeholders. Previous drafts in [`archive/2026-10-22-drafts/`](archive/2026-10-22-drafts/) are historical reference, not current guidance.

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
│   ├── research-topic/SKILL.md
│   └── ...                    # Other skill directories are placeholders
├── config/models.json          # Shared defaults, provider model IDs, and per-skill roles
├── config/agent-tiers.md       # How clients resolve those assignments
├── documentation/            # Requirements and historical decisions
├── install.sh                 # Shared shell implementation and install entry point
├── update.sh                  # Reconcile selected links with the checkout
├── remove.sh                  # Remove selected links owned by this checkout
├── tests/test_install.sh      # Shell installer regression tests
├── tests/evals/research-topic/ # Python runner, scenarios, fixtures and published results
├── AGENTS.md                  # Instructions for maintaining this repository
├── CLAUDE.md                  # Claude entry point for this repository
└── README.md
```

Use English for repository content, including test prompts, source fixtures, and published reports. Keep company requirements and project knowledge in their own repositories, and credentials, session history, and generated memory outside this repository.

Across projects, a reader should be able to find what starts an operation, what it decides, and where it talks to external systems. A small script can make those roles clear with named functions in one file. Larger applications can use modules or directories. See the [architecture rules](rules/architecture.md#application-and-component-architecture) for dependency direction and examples.

## Run the research evaluation

The [evaluation design](documentation/evaluations.md) defines how to compare skills and shared rules. The research experiments below measure role assignments, evidence and costs.

Run these commands from the repository root with `uv`. It reads [.python-version](.python-version), uses Python 3.12 and downloads a compatible interpreter on first use if needed. The evaluator uses only the standard library. Once Python is available, displaying a saved report and running the regression tests both work offline and consume zero model tokens. Install `uv` once on each machine. On macOS with Homebrew, use `brew install uv`. [Astral installation instructions](https://docs.astral.sh/uv/getting-started/installation/)

```bash
uv run tests/evals/research-topic/matrix.py
uv run python -m unittest discover -s tests/evals/research-topic
```

To measure a coordinator, add `--live`. You need Git, an authenticated client on your PATH (Codex CLI for the example below) and access to the models assigned to the coordinator and its team. This command requests **two live attempts**.

```bash
uv run tests/evals/research-topic/matrix.py --live --scenario routing --model gpt-6-luna --effort low
```

Python runs the experiment. `--model` selects the coordinator on both attempts. Each receives the same English brief and two source records. With the checked-in OpenAI settings, the skill recommendation assigns both researchers to Terra. Removing the recommendation selects the configured lightweight researchers (Luna) regardless of coordinator. The reviewer is assigned Terra in both attempts. The report records the models the client actually exposes. `--effort low` requests low reasoning effort for the coordinator and, in this scenario, its children. Add `--child-effort low` to hold the children's effort constant when varying the coordinator's effort.

Repeat `--model` or `--effort` to compare more settings. Each additional routing model/effort combination adds two attempts, and delegated work consumes usage. For one live attempt that checks a single participant's reading of the records, replace `routing` with `extraction`. Use [topics and solo](documentation/research-topic-evals.md#compare-delegation) to compare the cost and quality of splitting the same brief across fresh researchers or handling it alone.

Each live batch writes a new directory under `tests/evals/research-topic/results/` with `summary.md`, `summary.csv` and `details.json`. The Markdown report shows the task verdict, elapsed time and whole-team cost when known. Python checks facts, citations, roles and review evidence without calling a judge model. Only unresolved criteria need further evidence. [Grading instructions](documentation/research-topic-evals.md#grade-the-cases)

**Four of ten attempts passed on the English task.** Five omitted the required finding that the Swedish edition is a translation. The remaining attempt was unverified because the trace could not confirm that the reviewer received the draft citations. Sol 6.2 with the recommendation delivered the cheapest verified report at **$0.11566760**. Luna without the recommendation cost **$0.01805254** and missed the translation finding. The whole series used an estimated **$2.46662856** at the recorded API rates. [Five-model comparison in Markdown](tests/evals/research-topic/results/2026-11-29T160054Z-870376-93252bbj/summary.md) · [Findings, methodology and earlier multilingual runs](documentation/research-model-comparison.md)

### Run the five-model comparison

The November 2026 snapshots used researchers that inherited the coordinator model when the recommendation was absent. To reproduce that baseline and the original skill, use the historical checkout identified in the [comparison](documentation/research-model-comparison.md). New runs use the current skill and configuration.

```bash
uv run tests/evals/research-topic/matrix.py --live --preset openai-routing
```

1. The preset assigns the OpenAI `routing` task to five coordinators in order, starting with GPT-6.2 Astra, then GPT-6.2 Sol, GPT-6 Astra, GPT-6.1 Terra and GPT-6 Luna. Every coordinator runs once with and once without the recommendation, at `medium` reasoning effort. The runner alternates the order of the two conditions between adjacent pairs. [Saved experiment](tests/evals/research-topic/presets.json)
2. Each attempt starts the participant CLI in a fresh Git project with the English prompt, two records, skill and role configuration. The chosen session coordinates the task. It must assign a researcher to each edition, send a draft and citations to an independent reviewer, and deliver a supported answer. The two conditions vary only the recommendation in that project's model configuration.
3. Python saves the answer, elapsed time and evidence of execution. For Codex it reconciles usage from the coordinator and child sessions, then prices each model's uncached input, cached input and output separately. For Claude it records a team total when the client supplies a recognized price basis. An unavailable price stays unknown.
4. The runner writes a new snapshot and prints the location of both the Markdown report and the raw runs. The report separates successful client execution from task acceptance. For unresolved checks an assessor can add evidence to each raw run's `assessment.json` and run `--collect` on the batch without repeating the experiment. Commit the snapshot directory to track it in Git.

The paired table in `summary.md` shows the cost, time and verdicts side by side for each coordinator and effort. Percentage change uses the cost without the recommendation as its denominator. The batch cost per accepted task includes spending on failed and unverified attempts. An author choosing a skill's default team can use those figures to compare the cost of reaching the same acceptance criteria. To audit the published amounts offline, run `uv run python -m unittest discover -s tests/evals/research-topic -p test_recorded_costs.py`. This recomputes per-role Codex costs from recorded token counts and rates and checks the totals against the CSV exports.

### Evaluation command parameters

The entry point is `uv run tests/evals/research-topic/matrix.py`. Choose at most one of `--report`, `--collect` and `--live`. With no arguments it prints the latest archived Markdown report to standard output.

| Argument | Mode and effect |
| --- | --- |
| `-h`, `--help` | Print usage, accepted scenarios and presets, then exit. |
| `--report DETAILS_JSON` | Offline. Render one saved `details.json` to standard output with its recorded grades, times and prices. |
| `--collect RAW_RUN [RAW_RUN ...]` | Offline. Read one or more individual raw run directories, their assessment files if present, and available local accounting evidence. Write a fresh snapshot. Pass both conditions to keep a pair together. |
| `--live` | Start participant sessions. Requires a preset or at least one explicit coordinator model. Each session and any children consume usage. |
| `--results-dir DIR` | Directory containing snapshots. Defaults to `tests/evals/research-topic/results/`. A live run or collection writes a new directory here. With no mode flag the runner reads the latest snapshot here. |
| `--preset NAME` | Live. Load the provider, scenario, coordinator list and default effort from a saved experiment. Mutually exclusive with `--provider`, `--scenario` and `--model`. |
| `--scenario NAME` | Live. Repeat to select multiple scenarios. Defaults to `routing`. `all` selects all ten scenarios and runs eleven attempts per model/effort combination because `routing` is paired. [Scenario definitions and criteria](documentation/research-topic-evals.md#other-providers-and-scenarios) |
| `--model ID` | Live. Exact starting model ID. Repeat once per coordinator to compare. For `routing` the starting model remains the coordinator throughout. |
| `--effort LEVEL` | Live. Repeat to test multiple coordinator reasoning levels. Defaults to `medium` for this preset and for explicit model selection. Explicit values replace the preset's default. Use a level supported by the client/model, or `default` to omit the client setting. |
| `--child-effort LEVEL` | Live. Fix the child effort independently for `cost` and `routing`. Otherwise their prompts request the coordinator effort. `default` asks the children to use the provider default. |
| `--provider ID` | Live. Provider key for the participant client and role configuration. Defaults to `openai`. A paired run needs the provider's tier mappings and scoped recommendation. |
| `--client codex` or `--client claude` | Live. Select the authenticated CLI. Defaults to `claude` for `anthropic` and `codex` for other providers. The Claude adapter requires provider `anthropic`. |
| `--models-config FILE` | Live. Copy this role and tier configuration into the participant fixture. Defaults to [config/models.json](config/models.json). |
| `--rates-file FILE` | Live or collect. Supply the provider-specific price basis and USD per million tokens used for Codex accounting. Include every model actually used. Collection can reprice saved runs on the machine holding the session data. [Rate file format](documentation/research-topic-evals.md#other-providers-and-scenarios) |
| `--jobs N` | Live. Run 1 to 5 scenario/model/effort combinations concurrently, default 1. The two attempts of each pair still run sequentially. Summed attempt seconds may exceed wall-clock time. |

Three lower-level commands support inspecting a single attempt. Run them with `uv run tests/evals/research-topic/<script>`, replacing `<script>` with the filename below. All three accept `-h` or `--help`.

| Script and arguments | Use |
| --- | --- |
| `run.py CASE --model ID` | Run one live attempt. `CASE` is a single scenario name. `--provider`, `--client` and `--models-config` select the same inputs as the matrix. Omitting `--effort` leaves the coordinator setting unset. In `cost` and `routing`, child effort defaults to the requested coordinator effort or `medium`. Override with `--child-effort`. For paired cases supply exactly one `--recommendation present` or `--recommendation absent`. `--run-dir PATH` creates a new raw evidence directory, defaulting to a temporary directory. |
| `grading.py RAW_RUN [RAW_RUN ...]` | Print the current grade as JSON. `--template` prints an editable assessment for exactly one run. `--evidence` prints local observations for the assessor. Choose at most one of these flags. [Grading example](documentation/research-topic-evals.md#grade-the-cases) |
| `account_usage.py RAW_RUN [RAW_RUN ...]` | Print per-role Codex usage and estimated cost as CSV. `--database PATH` overrides the session database, which defaults to `state_5.sqlite` in `CODEX_HOME` or `~/.codex`. |

## What loads when

Only [collaboration](rules/collaboration.md) loads globally. Its [reading map](rules/collaboration.md#rules-for-the-task) applies with or without a skill. Follow every matching condition, including those in the selected rules. Reuse sections across phases. Navigation links alone require no extra reads.

For example, a local change to an existing validation rule can use the application, clean code and domain testing sections. Changing how a service acknowledges a message also calls for [system guarantees](rules/system-architecture.md#delivery-and-recovery) and [adapter checks](rules/testing-adapters.md), even if only one service changes. [Diagram guidance](rules/architecture-diagrams.md) applies when the design needs a new or updated view.

The default is `direct`. A clear request authorizes work within its scope. Use `mode: guided` to work through a solution together and agree on the approach before implementation. [Working modes](rules/collaboration.md#working-mode)

The implemented [define-task skill](skills/define-task/SKILL.md) guides business requirements, architecture, technical decisions, and task definitions. It supports service-level initiative plans and refinement within selected services. Its [task-plan format](skills/define-task/references/task-plan.md) records purpose, dependencies, acceptance, verification, and handoff context. Plans put the agreed stage's business logic and validation with dependency doubles before real integrations. The skill creates planning artifacts; it does not execute tasks or a PoC. See its [agreed requirements](documentation/define-task-requirements.md) and [historical implementation decision](documentation/2026-11-01-define-task-skill.md).

Use [research-topic](skills/research-topic/SKILL.md) to compare alternatives or answer a question with cited evidence. Unless you specify a team, the coordinator handles narrow questions and briefs that fit in a single short read directly. Independent searches normally get separate researchers with fresh contexts and bounded questions. The coordinator checks the returned passages and follows up on gaps or conflicts. If isolated workers are unavailable, it reports that limitation and can proceed alone unless delegation is required. Languages can define assignments when they separate the evidence. The report language is independent of the search languages.

The [review conditions](rules/review-scope.md) apply, including explicit requests for an independent source check. The report accounts for every question, identifies evidence gaps and labels any blocked required work as partial.

### Choosing a model for a skill

By default, `research-topic` keeps your session as coordinator, uses `lightweight` for bounded evidence collection and uses the shared reviewer tier when review is needed. This is a cost preference. Whether it saves money depends on the work, model rates and corrections. Change `skills.research-topic.roles.researcher` in [models.json](config/models.json) to `standard` for a different tier or `worker` to follow the shared worker default. Other skills keep their own settings. The saved OpenAI recommendation is limited to the supplied Finnish and Swedish materials and only applies under the [selection rules](config/agent-tiers.md).

Skill authors should measure the cost of completing the task to its acceptance criteria. Test automatic selection, research, and review separately when the roles differ. Compare candidate models on the same materials, check which model actually ran, and include delegated work and retries. Publish the measured scope and limits with the recommendation so users can decide whether it fits their tasks.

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
| Investigate independent topics | `$research-topic Compare the export formats and retention policies of these two products using their official manuals. Cite the evidence for each finding.` |
| Research a topic across languages | `$research-topic How do Nordic libraries describe their interlibrary loan services? Search in English, Finnish, Swedish, and Norwegian. Summarize in English.` |
| Implement an already agreed change | `mode: direct. Implement the approved retry plan and run its agreed checks.` |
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

Historical records remain under `documentation/`, including the [documentation and catalogue decision](documentation/2026-11-01-documentation-rules-and-skill-catalog.md) and [define-task decision](documentation/2026-11-01-define-task-skill.md). They describe their original context and verification, with notes pointing to superseding policy.

Client discovery and loading behavior checked against the official documentation linked above on 2026-11-12. The filesystem tests verify our scripts independently of those clients.
