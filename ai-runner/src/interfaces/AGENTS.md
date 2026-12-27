# Interfaces

Read the [runner instructions](../../AGENTS.md), [architecture](../../../rules/architecture.md) and [adapter testing](../../../rules/testing-adapters.md). In a scoped role projection, use the runner design guidance below. With a full checkout, also read the [runner design](../../../documentation/runner-design.md).

Put CLI and supervisor entry points, decoding, invocation permissions, admission, and mapping between commands and outcomes here. Depend on domain contracts and injected collaborators; do not bypass the domain to call infrastructure for business operations. Manual and automatic entry points must enforce the same approval, ownership and evidence rules, including when a supervisor is stopped. Read-only inspection never starts a paid model session.

Test entry points through their boundary with isolated fixtures and doubles, including denials and prohibited effects. Independent consumers can restart or scale without an orchestration model session. Interface admission and delivery must respect the durable ownership and recovery rules.

## Runner design for scoped roles

- Bind live execution to the exact approved plan and trusted runtime. Require authenticated human authority for approval, consequential answers, retry or reconciliation decisions and acceptance. Reject stale references, mismatched ownership, missing authority and uncertain effects before side effects.
- Use fixed recipe IDs for mandatory checks and invoke the checker with approved argv. Require trusted receipts for checks and review. Keep preview and inspection available without launching a model.
- On explicit resume, reconcile outstanding reservations, attempts, limits and effects before launch. Show unresolved questions again. Hand off the exact verified HEAD for human acceptance.
