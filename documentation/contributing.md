# Contribute to ai-config

Start with the [repository instructions](../AGENTS.md). Use English for project content. Keep lasting company and project documentation and decisions in their own repositories, and keep credentials, session history and generated memory outside this checkout.

## Where a change belongs

| Change | Primary home |
| --- | --- |
| Collaboration obligations and working modes | [Collaboration rules](../rules/collaboration.md). Agree on new modes or changes to the default before editing. |
| Standards for a specific kind of work | [Rules](../rules/). Follow the [shared requirements process](../rules/requirements.md#shared-requirements) when proposing a project pattern as a shared standard. |
| Task selection and procedures | [Skills](#skills). |
| Model defaults and delegated roles | [Model settings](../config/models.json) and the [selection guide](../config/agent-tiers.md). |
| Client-specific settings and packaging | [Codex roles, profiles and optional plugin](codex.md) and [installation](installation.md). |
| Optional local runner | [Build and workflows](ai-runner.md), [design](runner-design.md) and [package guidance](../ai-runner/AGENTS.md). |

Keep explanations of purpose, consumers, design rationale and operational tradeoffs with the affected capability. Use a decision record when a lasting decision needs a separate explanation. Preserve historical decisions and label proposals as such. Keep working plans, task cards, proposals and run history outside version control unless the user or target project requires a tracked document. See the [documentation rules](../rules/documentation.md), [decision records](../rules/decision-records.md) and [shared requirements](../rules/requirements.md#shared-requirements).

The improvement objective is to reduce cost and elapsed time per accepted change and human effort while preserving quality. Proposed targets are not measured results. For historical measurements and their limitations, see the [Wallet report](../tests/evals/experiments/wallet/).

The root installer entry points share [CLI orchestration](../install/interfaces.sh). Keep selection, ownership and action decisions on supplied facts in the [domain](../install/domain.sh). Keep discovery, checksums, staging, mutations and rollback in the [filesystem adapter](../install/infrastructure.sh).

## Skills

The shared installer provides the skills below. The optional [agent-temp plugin](codex.md#disposable-agent-files) adds a separate Codex skill for disposable files. Use `$name` in Codex or `/name` in Claude Code, followed by the brief. For example, run `$implement-change Implement the retry card in documentation/checkout/plan.md.` in the target project after the card is agreed. Announce the skill when using it.

| Skill | Result | Invocation |
| --- | --- | --- |
| [ai-runner](../skills/ai-runner/SKILL.md) | A project task inspection or exact owner decision request from the [task helper](../bin/ai-runner-task). | Explicit |
| [define-experiment](../skills/define-experiment/SKILL.md) | A new or updated [experiment definition](../tests/evals/experiments/AGENTS.md) with an offline preview. | Explicit |
| [define-task](../skills/define-task/SKILL.md) | An agreed plan for an initiative or selected services. See the [task-plan format](../skills/define-task/references/task-plan.md) and [original decisions](define-task-requirements.md). | Explicit or automatic |
| [deliver-task](../skills/deliver-task/SKILL.md) | A reviewed and approved delivery plan with its next authorized operation. See the [delivery guide](delivery.md). | Explicit |
| [design-test-cases](../skills/design-test-cases/SKILL.md) | Test scenarios mapped to acceptance criteria, with coverage gaps. | Explicit |
| [explore-architecture](../skills/explore-architecture/SKILL.md) | A documented design with options, decisions and relevant diagrams. | Explicit |
| [implement-change](../skills/implement-change/SKILL.md) | A verified implementation of an agreed card, stage or equivalent brief. See the [Codex launch example](codex.md#implement-a-planned-change). | Explicit or automatic |
| [research-topic](../skills/research-topic/SKILL.md) | A cited answer that accounts for each question and identifies evidence gaps. | Explicit or automatic |
| [resolve-conflict](../skills/resolve-conflict/SKILL.md) | Scoped proposed edits with a rationale or a blocking question for a true content conflict. | Explicit |
| [review-change](../skills/review-change/SKILL.md) | Independent findings, evidence and gaps for a change or correction. | Explicit |
| [verify-change](../skills/verify-change/SKILL.md) | Evidence, failures and gaps for each requested outcome of an existing change. | Explicit |
| [wallet-experiment](../skills/wallet-experiment/SKILL.md) | Matched Java Wallet workflow and model previews, with separate authorization for a repeat measurement. | Explicit |

Keep each skill's trigger and outcome in the `SKILL.md` frontmatter, and its task-specific decisions in the body. Enclose the frontmatter between two lines containing only `---`, starting at line one. [Update the installed Codex entry](installation.md#shared-destinations) when those fields change. Put conditional details in linked references. Set both clients' invocation policies consistently and use shared model settings for delegated roles. Close with observable `Finish when` criteria and the information to report when blocked. Resolve relative references from the real source directory.

## How instructions load

The global entry points lead to [collaboration](../rules/collaboration.md). Its [reading map](../rules/collaboration.md#rules-for-the-task) guides which detailed standards to read for each task, with or without a skill. Load the relevant sections and reuse them across phases so the session keeps the constraints it needs without loading the entire library.

Codex discovers its global `AGENTS.md` and skill metadata separately. Claude Code uses `CLAUDE.md`, with `@AGENTS.md` importing this repository's project instructions. Markdown links point to material agents can read as needed. Clients discover skill metadata before loading the body of a selected skill, and automatic selection depends on the model. See [Codex instructions](https://learn.chatgpt.com/docs/agent-configuration/agents-md), [Codex skills](https://learn.chatgpt.com/docs/build-skills), [Claude memory](https://code.claude.com/docs/en/memory) and [Claude skills](https://code.claude.com/docs/en/skills).

Instructions guide agent behavior. Use project tests, CI and runtime permissions for enforceable checks and boundaries.

## Check a change

- For lifecycle behavior, package contents or skill entry points, run `/bin/bash tests/test_install.sh` from the checkout root. The suite uses temporary homes and fixtures to check selection, ownership, failure recovery, relative references and each skill's completion and blocked criteria. After changing package contents, also run it from a fresh checkout of the commit to check the advertised files are tracked.
- With Python 3.9+ and Codex CLI 0.177.4, run `python3 tests/test_codex_discovery.py` from the checkout root. Set `CODEX_BIN` to an absolute executable path to check another client. The suite checks shared skills, invocation policies, global instructions and custom roles in a disposable home. In another home it installs the local `agent-temp` plugin and checks discovery of its skill and both untrusted stop hooks. Neither test starts a model session. Role discovery requires a client with delegation support in its offline model catalog.
- For the optional application, [build and verify the runner](ai-runner.md#verify-the-package). For changes to the README diagram, [render its Mermaid source](diagrams/README.md) and check the SVG.
- For workflow, rule or model comparisons, use the [evaluation guide](evaluations.md) and its offline checks first. Use the same task inputs and grading policy for each compared variant. Define any requested skill-only evaluation as an experiment. Record observed model assignments, scope, limitations, retries and delegated work with any recommendation.
- Check [review scope](../rules/review-scope.md) before implementation or handoff. Obtain [independent review](../rules/review.md) when required and follow the [atomic commit rules](../rules/commits.md).
