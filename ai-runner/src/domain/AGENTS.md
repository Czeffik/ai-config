# Domain

Read the [runner instructions](../../AGENTS.md), [architecture](../../../rules/architecture.md), [testing](../../../rules/testing.md) and [runner design](../../../documentation/runner-design.md).

Put commands, decisions, validation, immutable outcomes and minimal required ports here. Use supplied facts; perform no I/O, logging, SDK calls, process launches or adapter imports. Standard library and justified integration-independent libraries are allowed. Each business operation yields one outcome, including rejection. Test each decision first with explicit inputs and in-memory port doubles; cover prohibited effects as well as successful behavior. Keep the executable boundary checks and their negative fixtures green.

The planned event design links a role result, attempt evidence and one outcome event through an atomic transition intent. This lets independent consumers process the durable result without keeping a model session open. Define the necessary intent and port here; infrastructure owns the transaction, outbox, delivery and recovery. No domain result alone is a trusted receipt or authorization for an external effect.
