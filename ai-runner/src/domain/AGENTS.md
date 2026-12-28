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

## Local Java review policy

[Local review policy](local-review-policy.ts) keeps small Java experiments moving while protecting the operator from an unverified plan, lost evidence or a misleading demonstration. [Local delivery](local.ts) supplies the task, permitted business context and exact candidate and owns the order of roles, approval, edits and checks. The review policy classifies reports, keeps stable obligations across rounds and records author and reviewer evidence separately. The tracked delivery rules above continue to apply to tracked delivery.

Use a stable `id` and `duplicateKey` for a finding. Reports name the rule, trigger, consequence, evidence, minimal remedy, verification and affected milestone. A claim with missing evidence is a question. A confirmed mandatory failure or credible integrity risk blocks its milestone even when the report uses an advisory label. A bounded improvement needs a disposition. Optional value and cosmetic suggestions can remain pending without another session. Independent review can confirm a matching standing criterion from the current author. For example, an author can defer a cosmetic rename until the next API edit. A writer that replaces a relevant file or cited dependency supersedes earlier criteria for that evidence. Reopen the comment and retain the earlier response against its original candidate. A reopened bounded improvement goes to the author when a turn remains.

A sanitized code round reporting `{ "id": "save-count", "duplicateKey": "once", "priority": "should-fix" }` can record a criterion response `{ "id": "save-count", "decision": "declined", "evidence": "SubmissionTests asserts exactly one save" }` and an independent recheck `{ "id": "save-count", "decision": "resolved", "evidence": "Checked the assertion on the current candidate" }`. The abbreviated records omit other required fields. This response can use the existing independent review with zero edits and zero extra calls. Keep earlier IDs, evidence and risks even when a later reviewer omits them. Ask the owner about material disputes or changed requirements. Treat a passing build and an empty review as insufficient evidence to clear a pending material obligation.

[Round evidence](local-review-history.ts) binds the phase, positive round, baseline, exact plan or candidate, check and actual reviewing role. Code identity includes the selected file contents and checked Git diff. Recheck both on return from a corrector, including an empty edit batch. A drift stop clears current evidence and preserves the last verified candidate. Attempt evidence records the runner's role invocation and leaves usage unknown when the port supplies no usage facts. Snapshots and their content identities live in memory during the operation. Independent role evaluation supplies the meaning of the evidence. Structured validation can reject malformed, stale and inconsistent claims but cannot prove that a cited business fact is true.

The approval port may present a reviewed safe demonstration with exact release exclusions. A separate affirmative selection must match the plan and baseline, and the workflow waits for its record to succeed before implementation starts. Ordinary approval uses all requirements. A previously unlisted mandatory condition still blocks. The result preserves existing status and review detail along with current and last verified candidate references, inspection readiness, explicit flow evidence when observed by the check port, release requirements and unresolved decisions. Scope is limited to human inspection.

Run `npm --prefix ai-runner run test:unit` and `npm --prefix ai-runner run architecture` from the repository root. [Policy tests](../../tests/unit/local-review-policy.test.ts) exercise the real local workflow using in-memory effects, the real Wallet starter and supplied role findings. The cases establish how the workflow handles supplied findings. Reviewer detection, Java execution and product release require their own evidence.

## JVM planning contracts

Version 2 in [the profile](contracts.ts) pins [runtime approval](runtime-contracts.ts) and [JVM recipes](jvm-contracts.ts) together. Preserve version 1 encoding for npm. Require the exact command, toolchain, wrapper, dependency snapshot and independent suite and probe evidence at the application boundary. Supply verified source metadata separately from a receipt. A candidate tree and the Git commit used to compute its version are separate identities.

A [draft review](plans/draft-review.ts) is distinct from an execution review. Parsing its schema cannot establish issuer authority, fresh session ownership or durable settlement. Never adapt a legacy boolean pass into a version 2 receipt. Run the [contract cases](../../tests/contracts/) and [CLI draft regression](../../tests/integration/cli/jvm-draft.test.ts).

For JVM coverage, [verify the build context](jvm-build-context.ts) from independent Git observations before matching receipts. Bind an ordinary card or pre-sync tree to its verified parent. Bind a final stage or post-sync tree to the exact verified commit, including both observed merge parents for post-sync. Derive each recipe's application version from that source. A renewed pin requires a fresh subject comparison even when the commit is unchanged. Check historical cards against their original intent and observed direct child. See the [evidence cases](../../tests/unit/delivery/jvm-evidence.test.ts).

## Verify installed runtime assets

[Runtime preview and verification](runtime-install.ts) compare the authenticated release catalog and the canonical v1 manifest with independent observations of the installation root, full inventory and dependency closure. Keep the package digest and the authority digest separate. For example, a matching entry point cannot establish trust when another local import has changed. A preview grants no installation or launch authority. Before staging, authenticate the exact preview, reserve it and record a durable claim. Recheck that authority, current custody and the complete inventory under the write guard immediately before atomic publication. Verify the complete installed release before loading code. Exercise the [release identity cases](../../tests/unit/runtime-install.test.ts) with fresh observations and explicit unknowns.

## Local Java task decisions

[Branch admission](local-feature.ts) uses owner-supplied names and observed local refs. A name never proves ownership. [Increment verification](local-feature-increment.ts) binds a check and independent review to the same parent, candidate tree, attempt and approved scope. Keep these observations separate from registered delivery evidence. Run the local feature unit cases under [unit tests](../../tests/unit).
