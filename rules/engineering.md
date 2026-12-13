# Engineering

Apply to affected mechanisms within [architectural boundaries](architecture.md). Enforce ownership, contracts, dependency safety and data handling. Defaults, optional mechanisms and example tools remain choices. See [implementation](clean-code.md) and [verification](testing.md).

## Clients, resources, and dependencies

- Choose maintained, widely used, reputable libraries suited to the integration. Verify current quality beyond popularity. Build generic clients only for a concrete need.
- Check selected versions, including resolved transitive dependencies, against current public vulnerability data. Choose versions with no known CVEs affecting them. Record scope and date. Never silently waive a CVE for severity or assumed unreachability. Raise conflicts if no version qualifies. Checks cannot exclude undiscovered flaws.
- Configure frameworks, clients, pools and wiring in the responsible infrastructure or interface adapter. Reuse costly clients and services when concurrency permits. Scope singletons to one application or process lifetime within a distributed deployment.
- Separate reusable protocol access from integration-specific operations. For example, share one HTTP transport implementation across service-specific REST clients.
- Design every integration, including database and messaging clients, for composition behind a stable contract. Add caching, resilience or other capabilities as separate proxies or decorators that implement the same contract and delegate to the wrapped client. Change the wiring without changing tested clients or callers.
- Consider loading stable data once or caching repeated work. Define ownership, expiry, invalidation and concurrency. Respect agreed staleness limits.

## Time, resilience, and load

- Configure a shared UTC clock in infrastructure. Pass time explicitly or through a domain clock contract. Keep timezone rules in the business contract and hidden wall-clock reads out of business logic.
- Interfaces control admission and trigger concurrency. Infrastructure owns timeouts, retries, circuit breakers, bulkheads, outbound rate limits and recovery. Use only what the flow needs.
- Base retries and recovery on agreed conditions for safe repetition. Define limits and failure behavior. Preserve command and outcome semantics.
- Infrastructure persists and dispatches the [transactional outbox](system-architecture.md) when required. Internal libraries may implement it. Make transaction boundaries and delivery guarantees explicit and failures observable.

## Logging and observability

- Configure logs, traces, metrics and telemetry in adapters. They may observe domain events. Keep technical logging and telemetry dependencies outside the domain.
- Trace entry, external calls and outcomes. At relevant boundaries log correlation IDs, operation, result, duration and explicitly allowed metadata.
- For inbound and outbound traffic and telemetry attributes, omit full requests and responses by default. Allowlist and suitably mask or redact payload fields. Exclude secrets, confidential data and sensitive personal information.
- Choose tools to fit the project. OpenTelemetry, Datadog, Splunk, Jaeger, Kibana, Grafana, Prometheus and Loki are examples.
