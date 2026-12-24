# Interfaces

Read the [runner instructions](../../AGENTS.md), [architecture](../../../rules/architecture.md), [adapter testing](../../../rules/testing-adapters.md) and [runner design](../../../documentation/runner-design.md).

Put CLI and supervisor entry points, decoding, invocation permissions, admission, and mapping between commands and outcomes here. Depend on domain contracts and injected collaborators; do not bypass the domain to call infrastructure for business operations. Manual and automatic entry points must enforce the same approval, ownership and evidence rules, including when a supervisor is stopped. Read-only inspection never starts a paid model session.

Test entry points through their boundary with isolated fixtures and doubles, including denials and prohibited effects. In the planned event-driven application, independent consumers can restart or scale without an orchestration model session; interface admission and delivery must respect the durable ownership and recovery rules. The production CLI and consumers are not implemented by this bootstrap.
