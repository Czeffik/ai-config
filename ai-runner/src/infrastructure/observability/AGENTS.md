# Local diagnostics

Follow [infrastructure](../AGENTS.md). Decorate the existing port and delegate once. Extend signals.ts for approved labels or add a provider for another local sink. Keep queues and files bounded, correlations opaque and metrics low in cardinality. Never log prompts, credentials or arbitrary error text. Diagnostic failures must preserve the operation's result or exception.

Use [telemetry tests](../../../tests/integration/observability) with real worker threads, private Pino files and OpenTelemetry providers. Check result labels, nested spans, redaction, saturation, slow or invalid callbacks and shutdown. Wait for the expected record before closing a sink that may drop pending samples.
