# Define-task skill

Date: 2026-11-01. Status: implemented and verified.

Policy update, 2026-11-12: the skill now uses the selected work mode in the [collaboration agreement](../rules/collaboration.md) and the current [review policy](../rules/review.md). The decisions and verification below describe the original implementation, not verification of these later changes.

- Decision: implement [define-task](../skills/define-task/SKILL.md) as a guided planning workflow with a focused [task-plan format](../skills/define-task/references/task-plan.md), following the [agreed requirements](define-task-requirements.md).
- Reason: initiatives and concrete service changes need consistent business agreements, architecture, and executable task definitions while retaining different planning depths. Shared rules remain the primary source for quality standards.
- Decision: express business-first validation as task dependencies within the agreed stage. Actual business logic is verified with dependency doubles before real integrations; defining those tasks does not execute them.
- Consequence: initiative plans can be refined service by service using the same skill. Readiness, approval, and evidence of completed implementation remain distinct.
- Correction from forward exercises: make independently completable task acceptance depend only on declared prerequisites, place cross-task scenarios in a joining milestone, and assign the complete required architecture-test coverage and local/CI enforcement to concrete tasks.
- Limit: other skills remain empty placeholders. Installation behavior and global configuration are unchanged.

## Verification and review

- The bundled `skill-creator` validator passed. Its PyYAML dependency was installed only in an isolated temporary directory; no repository or global dependency configuration changed.
- Local links, heading anchors, final newlines, and trailing whitespace were checked in all five changed documents. `git diff --check` passed for tracked changes.
- `bash tests/test_install.sh` passed in isolated temporary homes, including shared-reference resolution through skill directory symlinks. No real user configuration was activated.
- Independent requirements review before implementation found no material mismatch with the agreed scope. Independent artifact review assessed the procedure and task format against those agreements and shared rules.
- Isolated forward exercises covered clarification and draft planning for a multi-service cancellation initiative, refinement of an approved subscription-service task, and definition of a small private-method rename. They used simulated project material, not live applications.
- The service exercise exposed an undeclared dependency between tasks described as parallel and incomplete architecture-check planning. The instructions were corrected, the service exercise was repeated from the original sources, and verification details received targeted follow-up. Independent re-review confirmed the dependency and architecture-check corrections; no material finding remained.
- The initiative exercise kept unresolved business decisions separate and withheld implementation readiness. Reviewers were deliberately unavailable inside the exercises; their outputs correctly disclosed this instead of claiming plan reviews or application checks had occurred. Independent review of the skill and exercise artifacts was performed separately using the configured `standard` reviewer tier.

These checks establish behavior in the exercised scenarios and document/reference validity. They do not establish automatic client discovery, behavior on every future initiative, or correctness of any application implementation. Application execution and global activation were outside this task.
