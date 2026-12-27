# Verify telemetry and reports

Run `node_modules/.bin/vitest run tests/integration/observability`. Exercise actual Pino output and OpenTelemetry workers using private [sinks](../../fixtures/observability/sinks.ts). Keep a destination shared only by the workers in a single contention scenario.

Wait for a positive control before asserting a sensitive field or forged callback is absent. Fail on malformed completed rows. For example, retain the successful delivery even when one sink cannot open. Verify private report totals, unknown usage and scoped omissions independently. Close each owned worker before removing that case's files, including on failure.
