# Guidance for trusted Git tasks

Use [the offline preview](project-tasks.md#preview-guidance-offline) to inspect how a scope would be resolved before planning. The launcher applies the same resolver to the actual roles in `task plan`, `task run`, and their revision and continuation commands. Preview models one example step. Each real task resolves guidance against the scope of the current role.

## Resolve rules for each path

System, user and enforced runtime constraints always apply. Use the applicable sections of the pinned ai-config rules and skills as a baseline. Layer the target's root guide over that baseline, then each applicable ancestor guide down to the affected file's directory. Keep compatible obligations.

The following example assumes a task to design and add two maintenance scripts, `maintenance/deploy/restart` and `maintenance/archive/rotate`.

| Source                                                   | Example instruction                            | Result                                                                                                                               |
| -------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| [ai-config architecture rules](../rules/architecture.md) | Prefer Node.js with TypeScript for automation. | This baseline preference applies wherever the project leaves the choice open.                                                        |
| Target root `AGENTS.md`                                  | Write maintenance scripts in Python.           | Both paths inherit Python until a nearer applicable guide changes the choice. Other compatible architecture obligations still apply. |
| Target `maintenance/deploy/AGENTS.md`                    | Write deployment scripts in PowerShell.        | The nonempty override at this directory suppresses this file.                                                                        |
| Target `maintenance/deploy/AGENTS.override.md`           | Write deployment scripts in Bash.              | Use Bash for `maintenance/deploy/restart` and Python for `maintenance/archive/rotate`.                                               |

A missing or empty override falls back to the ordinary guide at that directory. Automatic discovery never grants a sibling's guide authority over this path. An explicit import binds the requested text to the importing guide's paths. For a linked guide outside its own subtree, use the requested reference material without extending that sibling's local exceptions. Ordered bindings record the requiring directory and affected paths even when identical source text is delivered once. The resolver applies structural precedence and supplies the prose precedence rules to each role. The runner does not infer arbitrary contradictions from prose. Roles report remaining conflicts that prevent a decision as planning questions, blocking review findings or a guidance issue in the affected assignment.

Use a direct Markdown instruction such as `Read [maintenance checks](checks.md#maintenance-checks).` or a list item such as `- Code → [maintenance checks](checks.md#maintenance-checks)`. The resolver recognizes direct `read`, `follow`, `apply`, `use` and `check` instructions and condition lists used by the shared collaboration and testing rules. Required links resolve from the containing source within the same pinned tree. Use relative Markdown paths and, when needed, a unique heading fragment such as `#maintenance-checks`. Ordinary references and links inside code examples are optional.

Target directory guides named `AGENTS.md` or `AGENTS.override.md` under `skills/` follow the same discovery, override and import rules. This gives roles the applicable maintainer instructions when they work on a skill or its supporting files. An imported standalone procedure, including `skills/<name>/SKILL.md` and procedure references under `skills/`, must match the pinned canonical source and its role mapping.

Project guides can require each other. The resolver follows each required source or heading once per importing guide, subject group and affected path list, then continues checking the remaining required links. A cycle in distribution guidance stops resolution.

## Edit a launcher excerpt

The [section map](../ai-runner/src/domain/project-guidance-map.ts) selects a marked excerpt with `block(path#id, audience, delivery, condition?)`. Keep the ID unique within its file. Changing the heading or rewording the instruction leaves its selection and position intact. For example, an author block applies during implementation and correction.

```markdown
<!-- runner:start implementation-scope -->
Stay within the assigned paths and contract.
<!-- runner:end implementation-scope -->
```

Put each delimiter on its own line or use inline comments for a boundary inside a paragraph. The resolver preserves the original text between them, excluding the adjacent line breaks on delimiter lines. For a list item starting with `- <!-- runner:start … -->`, indent the first line of content by two spaces. These two continuation spaces stay outside the excerpt. Code spans, fenced examples and indented code cannot supply delimiters. Keep blocks separate. A missing, empty, duplicated or unpaired required block stops delivery with its source ID even if the old heading remains.

Other rows still select headings. Imports of standalone procedures remain restricted to their active role mapping. For other guides, an explicit Markdown heading link requests the heading’s text. If a launcher heading and a narrower block share an ID, the heading appears as `#heading:id` in the evidence and the block keeps `#id`. Project heading links retain their usual form.

Adding comments changes the pinned file digest. A project that imports a local copy of a standalone procedure must update the copy and launcher together or continue with the matching earlier launcher. Compare the [offline preview](project-tasks.md#preview-guidance-offline) with the actual role submissions using `npm --prefix ai-runner run test:project` from the repository root.

### Declare required imports

The original thirteen launcher excerpts have no imports. A `block` row defaults to `"none"`. To declare dependencies, set the fifth argument to `"declared"` and place one requirement per line immediately after the closing marker. Keep these lines together. The [review scope](../rules/review-scope.md) uses a conditional import, while the [review criteria](../rules/review.md) require the system architecture rules whenever that block applies.

```markdown
<!-- runner:start local-checks -->
Consult the data policy when reviewing the change.
<!-- runner:end local-checks -->
<!-- runner:require data.md#checks if review -->
```

Paths and heading fragments follow the same relative link rules as other required imports. Omit `if review` for an unconditional dependency. The resolver uses the declarations in order, so editing a verb inside the block cannot add or drop a requirement. A launcher block configured for declarations must have at least one. Adding an undeclared dependency to a `"none"` block also stops delivery.

Project guides can opt in with the same marked block and requirement lines. The compatibility reader still recognizes Markdown instructions outside declared blocks and in guides without declarations. The initial planner excludes linked guides from ordinary file evidence even when a requirement is inactive or reached through a nested guide.

## Guidance and authority by phase

| Phase                         | Path scope                                                                                             | Standalone guidance reused                                                                                                                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Root planning                 | Project root and known recipe scope. Revision also uses the preceding plan's known paths and subjects. | [deliver-task](../skills/deliver-task/SKILL.md#plan-or-resume), [define-task](../skills/define-task/SKILL.md), [requirements](../rules/requirements.md) and [review](../rules/review.md).                |
| Step detailing                | One step in a multi-step plan. The exact files, subjects and dependencies carry forward.               | [One-service refinement](../skills/define-task/references/plan-one-service.md) and [task cards](../skills/define-task/references/task-plan.md#task-card).                                                |
| Independent plan review       | Full proposed scope, including paths found during planning.                                            | [Plan checks](../skills/define-task/references/task-plan.md#check-the-plan), [review scope](../rules/review-scope.md) and [review criteria](../rules/review.md).                                         |
| Implementation and correction | Current assignment. Corrections also get candidate evidence and applicable check or review findings.   | [Implement-change](../skills/implement-change/SKILL.md) and its [single-assignment procedure](../skills/implement-change/references/implement-one-assignment.md), with implementation and testing rules. |
| Independent code review       | Current step, with cumulative scope and evidence on the final step.                                    | Applicable [review criteria](../rules/review.md) and the [implementation review procedure](../skills/implement-change/SKILL.md#review-verify-and-commit).                                                |
| Commit preparation            | Exact staged change and reviewed evidence for the current step.                                        | Runner-owned checks for the approved title and evidence under [atomic commit rules](../rules/commits.md).                                                                                                |

The [recipe and plan](project-tasks.md#configure-another-project) group files by subject. The [section map](../ai-runner/src/domain/project-guidance-map.ts) uses the union of relevant subjects for baseline guidance. It evaluates project conditions separately for each applicable group. For example, an adapter rule imported by two directories can apply only to the paths that involve the adapter. A revision uses the current recipe's assignments for declared paths and keeps other previously discovered paths until a new draft arrives.

After each draft the runner resolves newly discovered scope for planning and checks all reachable instructions before sending a detail or review request. In the default `detailed` planning mode, a single step skips detailing. A zero correction allowance skips correction.

Set `"planningMode": "single"` in the trusted recipe to have the planner refine every step in the same submission. The planner receives the refinement procedure and applicable path and subject guidance. The independent reviewer receives the proposed scope, including newly discovered obligations, and requests a revision when the draft misses an applicable requirement. The revised planner receives those findings and the discovered paths and subjects. Each revision needs fresh independent review and approval of the exact resulting plan. Single-mode reports have an empty `detailSessions` map. Omitting `planningMode` keeps detailed planning for existing recipes and snapshots.

Planning, detailing, plan review and writing share the [integration prerequisite](../skills/implement-change/SKILL.md#dispatch-ready-assignments) where applicable. Checks run after the step's complete edit. Before connecting a real integration, cite existing verification of the business scenarios with real domain logic and doubles. If evidence is missing, plan a runnable predecessor that supplies it. Keep each step buildable and verify the boundaries it changes. Only assign paths that need an authorized edit.

The root planner receives the remaining role calls after its current start and the minimum execution reserve per step. Planning without a check environment reserves no execution calls. Budget one plan review in either mode. A multi-step draft in detailed mode also needs a detail call for each step without [reusable detail](project-tasks.md#script-individual-decisions). A two-step draft in single mode with two writers and two code reviews needs six starts before revisions or corrections.

The [atomic commit rules](../rules/commits.md) and project `Committing` conditions reach planners, both reviews and commit preparation. Each step produces one independently verifiable commit. The plan reviewer checks `plannedCommits` under the recipe’s [subject policy](project-tasks.md#configure-another-project). In `title` mode the step title is the subject. Both draft modes defer the subject until the checked tree exists. Only `draft-or-title` supplies the title as a fallback for review. Reviewers must block conflicts with applicable commit policies.

All phases apply [collaboration](../rules/collaboration.md) and rules selected for their subjects. The role prompt includes the mandatory excerpts and the exact selected reference text. Only the implementer and corrector can edit a scoped copy. The runner owns staging, command execution and Git commits. The runner checks the immutable tree and parent, nonempty diff, exact path list, passed check commands and review of that same change before committing the exact reviewed subject. The approved step title needs no drafting call. An optional read-only subject draft uses the pinned commit guidance and the checked tree and parent before independent review. An optional test draft uses the step’s implementation guidance without edit permissions. Approval binds both draft templates when enabled. Project prose, skill content and model settings cannot authorize those effects or change role permissions, isolation, trust or approval. See [the operator approval gates](project-tasks.md#script-individual-decisions).

## Inspect the pinned evidence

A task keeps the launcher Git revision and target base it started with. Role preparation reads governing text from those Git objects, including after revision or resumption. A candidate may edit a guide and reviewers can assess the proposed change as evidence. The earlier guide still governs that task. The plan reference binds the pins, planned scope, recipe, requested settings and expected guidance. Revising a plan requires fresh review. Model and effort requests come from the pinned launcher's [model configuration](../config/models.json) and validated recipe overrides.

Compare a preview phase with `calls[].guidance` in the private task report. Both show selected and skipped sections with reasons, ordered bindings and the projection digest. Look up the text and Git revision in the preview's `sources`. A live call records requested settings, the template digest, the delivered guidance digest and each selected file and excerpt digest. Observed settings and use remain unknown without independent evidence. The plan's `guidanceDigest` covers the reachable deliveries. Approval and resumption check it again. The report's `changes` records commit guidance and the links to checked and reviewed evidence. Keep reports and guidance private.

Preview reads the recipe's planning mode. In single mode, `initialPlanning` includes the known recipe scope, the scoped planner preview adds subjects and paths from the example, and `detail` is null. The complete planning and independent review previews include the corresponding refinement guidance.

### Guidance limits

Preview and submission apply the same three [limits per resolution](../ai-runner/src/domain/guidance-limits.ts).

- The runner inspects up to 64 pinned files across the launcher and target, including empty overrides. This bounds Git reads for wide assignments.
- Each complete file can occupy up to 512 KiB of UTF-8. A required link can select a section of a larger guide, and the runner checks the complete file before selecting the section. Together the file limits bound raw guidance to 32 MiB.
- Both the selected projection and the rendered role instructions can occupy up to 256 KiB of UTF-8. This budget includes bindings, headings and mandatory excerpts, plus the role template when rendered. The separate [512 KiB prompt limit](../ai-runner/src/infrastructure/config/project-roles.ts) leaves room for source context, change and evidence. The [64 KiB preview input limit](../ai-runner/src/infrastructure/config/project-preview.ts) applies to the request JSON.

Missing or inaccessible required sources, ambiguous links or headings, unsupported active conditions, and exceeded limits stop affected submissions. Inspect the reported phase or source. When a governing file must change, commit the correction and start a new task against it. Narrow overly broad assignments and their review scope if the combined instructions do not fit. [Runner scope for an assignment](../ai-runner/AGENTS.md#scope-for-a-runner-assignment)

## Compare with native discovery

| Product                    | How guidance reaches the model                                                                                                                                                                                                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex project instructions | Codex checks its home and walks from the project root to the working directory. It takes one nonempty file per directory, preferring the override. Fallback names and the 32 KiB default project limit are configurable. [Codex project instructions](https://learn.chatgpt.com/docs/agent-configuration/agents-md) |
| Codex and ChatGPT skills   | The products discover available skills and can activate them explicitly or by task match. Selected skills expose the full `SKILL.md` and can include references and scripts. [Build skills](https://learn.chatgpt.com/docs/build-skills)                                                                            |
| ChatGPT Projects           | Instructions are set in Project settings, apply to that project's chats and override global custom instructions. Project chats can also use its files and other context. [Projects in ChatGPT](https://help.openai.com/en/articles/10169521-projects-in-chatgpt)                                                    |
| ai-runner Git tasks        | The runner selects committed sources by role and affected path across the full assignment, including siblings. It disables native project instruction loading and supplies pinned skill excerpts explicitly to the isolated client. The Git snapshots supply all governing project and skill text.                  |
