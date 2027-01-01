# Domain decisions

Read the [runner instructions](../../AGENTS.md), [architecture](../../../rules/architecture.md) and [testing](../../../rules/testing.md). For a scoped role projection, apply the task decisions below. With a full checkout, also read the [runner design](../../../documentation/runner-design.md).

Each business command, including a read, returns one immutable outcome. Represent rejection explicitly. Validate supplied facts before requesting effects through minimal domain ports. Use the standard library and justified integration-independent libraries. Keep I/O, logging, process launches, SDKs and adapter imports outside this directory.

Write [decision tests](../../tests/unit) first with explicit inputs and in-memory ports. Assert outcomes and absence of prohibited calls. Preserve the executable [boundary checks](../../tests/unit/architecture.test.ts) and negative fixtures.

Follow the [operation flow](../AGENTS.md). Keep a command's shape, required fields and related input constraints in one named validator. Decide policy only on validated data. When a port returns evidence later, check its identity and provenance separately, before using it. A validator must never reserve, write or launch.

## Local project tasks

[Task decisions](project-task.ts) freeze an ordered plan and its project settings. [The foreground workflow](project-flow.ts) advances that same state for both interactive and scripted use. Planning has no build prerequisite. Keep each attempt reserved until its outcome and next step are saved together. For example, a failed [suite observation](project-gates.ts) can request a bounded correction of the last frozen candidate. A typed `notStarted` outcome may clear a setup or check reservation only after re-inspecting the unchanged candidate. Save the refusal and the stop reason with the cleared intent. Bind a writer's structured omission to the measured staging attempt. Check that candidate normally and carry the omission and any gate failure into bounded correction. Require a measured completion before subject drafting or review. [Verification](project-verification.ts) matches the refusal to the adjacent reservation and exact approved gate without advancing the gate index. An uncertain launch, exit or cleanup leaves the intent pending.

After approval, guidance and budget checks, ask for checker readiness before reserving a test draft, implementation or correction. Pass the approved image and timeout, and recheck the candidate after a ready result. A refusal stops at the same phase without consuming a role call or reservation. An explicit resume checks readiness again.

[Project review](project-review.ts) keeps source findings separate from requests for verification. A rebuttal must cite the current diff and leave the measured writer copy unchanged. Preserve outstanding questions across edits. [Verification](project-verification.ts) requires ordered settled gates and the latest independent verdict for the exact attempt. An approved probe proves only its own assertions. See [review questions](../../../documentation/project-tasks.md#resolve-review-questions).

[Guidance limits](guidance-limits.ts) supply the same file and instruction byte bounds for task preview and actual submissions.

Run `node_modules/.bin/vitest run tests/unit/project-task.test.ts tests/unit/project-flow.test.ts tests/unit/project-readiness.test.ts` from `ai-runner/`. Verify the failing path invokes no commit and the passing path reviews the exact corrected tree. Run `node_modules/.bin/vitest run tests/unit/project-launch-refusal.test.ts` to verify that retry starts at the refused gate and that a forged settlement blocks replay.
