# Domain

Read the [runner instructions](../../AGENTS.md), [architecture](../../../rules/architecture.md) and [testing](../../../rules/testing.md). In a scoped role projection, use the runner design guidance below. With a full checkout, also read the [runner design](../../../documentation/runner-design.md).

Put commands, decisions, validation, immutable outcomes and minimal required ports here. Use supplied facts; perform no I/O, logging, SDK calls, process launches or adapter imports. Standard library and justified integration-independent libraries are allowed. Each business operation yields one outcome, including rejection. Test each decision first with explicit inputs and in-memory port doubles; cover prohibited effects as well as successful behavior. Keep the executable boundary checks and their negative fixtures green.

The event design links a role result, attempt evidence and one outcome event through an atomic transition intent. This lets independent consumers process the durable result without keeping a model session open. Define the necessary intent and port here; infrastructure owns the transaction, outbox, delivery and recovery. No domain result alone is a trusted receipt or authorization for an external effect.

## Runner design for scoped roles

- Validate run, approved plan, expected state version, ownership and relevant evidence before requesting effects. Accepted outcomes identify the committed transition and its evidence. Keep technical faults separate from business rejections.
- Require a distinct passing receipt for each applicable recipe and independent review of the exact candidate before a commit or approved task sync. Must fix and Should fix both block.
- Bind human answers to the question ID and generation. A clarification releases affected work for reconsideration. A requirement change reopens planning. Stale generations reject.
- Preserve unknown usage and distinguish it from attested absence. Reimporting an identical observation is idempotent. Reject conflicting observations.
