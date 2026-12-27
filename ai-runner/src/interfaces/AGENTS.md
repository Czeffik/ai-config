# Interfaces

Read the [runner instructions](../../AGENTS.md), [architecture](../../../rules/architecture.md) and [adapter testing](../../../rules/testing-adapters.md). In a scoped role projection, use the runner design guidance below. With a full checkout, also read the [runner design](../../../documentation/runner-design.md).

Own CLI and supervisor triggers, decoding, invocation permissions, admission and responses. Extend an existing adapter for another operation on the same trigger. Add a sibling for a distinct protocol. If HTTP is introduced, map the request to the same domain command and its single outcome, including rejection, to the response. Never put business decisions in a controller or call infrastructure to bypass a domain operation.

Use domain contracts and injected collaborators. Keep approval, ownership and evidence identical for manual and automatic paths, even when stopped. Inspection never starts a paid session. Consumers must restart and scale independently without an orchestration model session. Preserve durable ownership and recovery across redelivery.

Exercise the real entry point with isolated fixtures and doubles. Check command, outcome, denied calls and absence of prohibited effects.

Follow the [operation flow](../AGENTS.md). Give each wire format a named decoder. Pass a decoded command to the domain and map its outcome. Avoid duplicating business validation in an HTTP, CLI or worker handler. Verify malformed transport input never reaches the operation.

## Runner design for scoped roles

- Bind live execution to the exact approved plan and trusted runtime. Require authenticated human authority for approval, consequential answers, retry or reconciliation decisions and acceptance. Reject stale references, mismatched ownership, missing authority and uncertain effects before side effects.
- Use fixed recipe IDs for mandatory checks and invoke the checker with approved argv. Require trusted receipts for checks and review. Keep preview and inspection available without launching a model.
- On explicit resume, reconcile outstanding reservations, attempts, limits and effects before launch. Show unresolved questions again. Hand off the exact verified HEAD for human acceptance.
