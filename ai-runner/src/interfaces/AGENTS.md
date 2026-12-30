# Interfaces

Read the [runner instructions](../../AGENTS.md), [architecture](../../../rules/architecture.md) and [adapter testing](../../../rules/testing-adapters.md). In a scoped role projection, use the guidance below. With a full checkout, also read the [runner design](../../../documentation/runner-design.md).

Own decoding, invocation permissions, admission and responses for the CLI and typed helper. Use domain contracts and injected collaborators. Keep the same approval, ownership and evidence checks on both paths. Inspection never starts a paid session.

Exercise the real entry point with isolated fixtures and doubles. Check command, outcome, denied calls and absence of prohibited effects.

Follow the [operation flow](../AGENTS.md). Give each wire format a named decoder. Pass a decoded command to the domain and map its outcome. Avoid duplicating business validation in an HTTP, CLI or worker handler. Verify malformed transport input never reaches the operation.
