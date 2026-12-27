# Local telemetry probes

Use [captureSinks](sinks.ts) and local worker providers to observe logs, metrics and spans. Submit an invalid record beside a valid control and verify only the control survives. An unreadable file cannot prove that private output was suppressed.

Run the [observability integration cases](../../integration/observability/). Give each case its own marker directory. Release stalled providers and await shutdown before checking final absence or duplicate counts. Clean only that case's workers and sink files even if an assertion fails.

Pass the current Vitest context to `captureSinks(context)` so its completion hook belongs to the calling case. Hold the returned handle until all observations have settled. A shared sink registry can close a peer’s worker while it is still writing.
