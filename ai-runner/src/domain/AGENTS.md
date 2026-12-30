# Domain decisions

Read the [runner instructions](../../AGENTS.md), [architecture](../../../rules/architecture.md) and [testing](../../../rules/testing.md). In a scoped role projection, use the runner design guidance below. With a full checkout, also read the [runner design](../../../documentation/runner-design.md).

Each business command, including a read, returns one immutable outcome. Represent rejection explicitly. Validate supplied facts before requesting effects through minimal domain ports. Use the standard library and justified integration-independent libraries. Keep I/O, logging, process launches, SDKs and adapter imports outside this directory.

Extend the area that owns the rule. For example, change card eligibility in `delivery` for both manual and automatic work. Create a separate domain when a distinct set of decisions and invariants needs its own vocabulary, as usage accounting does. A new CLI verb, provider or card sequence alone needs no new domain. Keep shared profile and evidence contracts here.

Link the role result, attempt evidence and one outcome event in an atomic transition intent so consumers can proceed without an open session. Infrastructure owns the transaction, outbox, delivery and recovery. A domain result alone proves neither receipt provenance nor authorization for an external effect.

Write [decision tests](../../tests/unit) first with explicit inputs and in-memory ports. Assert outcomes and absence of prohibited calls. Preserve the executable [boundary checks](../../tests/unit/architecture.test.ts) and negative fixtures.

Follow the [operation flow](../AGENTS.md). Keep a command's shape, required fields and related input constraints in one named validator. Decide policy only on validated data. When a port returns evidence later, check its identity and provenance separately, before using it. A validator must never reserve, write or launch.

## Runner design for scoped roles

- Validate run, approved plan, expected state version, ownership and relevant evidence before requesting effects. Accepted outcomes identify the committed transition and its evidence. Keep technical faults separate from business rejections.
- Require a distinct passing receipt for each applicable recipe and independent review of the exact candidate before a commit or approved task sync. Must fix and Should fix both block.
- Bind human answers to the question ID and generation. A clarification releases affected work for reconsideration. A requirement change reopens planning. Stale generations reject.
- Preserve unknown usage and distinguish it from attested absence. Reimporting an identical observation is idempotent. Reject conflicting observations.

## Local Java experiments

For changes to the Java experiment, follow the applicable [review and budget guidance](local-java-review.md) and [branch and role context guidance](local-java-context.md). Read them from the same revision as this guide. A scoped role missing an applicable guide must stop and report the missing source.

## JVM planning contracts

Version 2 in [the profile](contracts.ts) pins [runtime approval](runtime-contracts.ts) and [JVM recipes](jvm-contracts.ts) together. Preserve version 1 encoding for npm. Require the exact command, toolchain, wrapper, dependency snapshot and independent suite and probe evidence at the application boundary. Supply verified source metadata separately from a receipt. A candidate tree and the Git commit used to compute its version are separate identities.

A [draft review](plans/draft-review.ts) is distinct from an execution review. Parsing its schema cannot establish issuer authority, fresh session ownership or durable settlement. Never adapt a legacy boolean pass into a version 2 receipt. Run the [contract cases](../../tests/contracts/) and [CLI draft regression](../../tests/integration/cli/jvm-draft.test.ts).

For JVM coverage, [verify the build context](jvm-build-context.ts) from independent Git observations before matching receipts. Bind an ordinary card or pre-sync tree to its verified parent. Bind a final stage or post-sync tree to the exact verified commit, including both observed merge parents for post-sync. Derive each recipe's application version from that source. A renewed pin requires a fresh subject comparison even when the commit is unchanged. Check historical cards against their original intent and observed direct child. See the [evidence cases](../../tests/unit/delivery/jvm-evidence.test.ts).

## Verify installed runtime assets

[Runtime preview and verification](runtime-install.ts) compare the authenticated release catalog and the canonical v1 manifest with independent observations of the installation root, full inventory and dependency closure. Keep the package digest and the authority digest separate. For example, a matching entry point cannot establish trust when another local import has changed. A preview grants no installation or launch authority. Before staging, authenticate the exact preview, reserve it and record a durable claim. Recheck that authority, current custody and the complete inventory under the write guard immediately before atomic publication. Verify the complete installed release before loading code. Exercise the [release identity cases](../../tests/unit/runtime-install.test.ts) with fresh observations and explicit unknowns.

## Local project tasks

[Task decisions](project-task.ts) freeze an ordered plan and its project settings. [The foreground workflow](project-flow.ts) advances that same state for both interactive and scripted use. Planning has no build prerequisite. Keep each attempt reserved until its outcome and next step are saved together. For example, a failed [suite observation](project-gates.ts) can request a bounded correction of the last frozen candidate. Keep v1 replacement queues inspection-only. An uncertain check exit must leave the intent pending. Local operator decisions confer no registered delivery authority.

[Project review](project-review.ts) keeps source findings separate from requests for verification. A rebuttal must cite the current diff and leave the measured writer copy unchanged. Preserve outstanding questions across edits. [Verification](project-verification.ts) requires ordered settled gates and the latest independent verdict for the exact attempt. An approved probe proves only its own assertions. See [review questions](../../../documentation/project-tasks.md#resolve-review-questions).

[Guidance limits](guidance-limits.ts) supply the same file and instruction byte bounds to task preview and Java role context. Apply the bounds within each workflow's own selection and refusal policy. Count decoded guidance in UTF-8 bytes.

Run `node_modules/.bin/vitest run tests/unit/project-task.test.ts tests/unit/project-flow.test.ts` from `ai-runner/`. Verify the failing path invokes no commit and the passing path reviews the exact corrected tree.
