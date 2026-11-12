# Engineering

Scope: technical implementation and the mechanisms affected by a change, within the boundaries defined by [architecture](architecture.md). Ownership, contracts, dependency safety, and data-handling requirements are standards. Explicit defaults, optional considerations such as caching, and example tools do not mandate additional mechanisms. Use [clean-code rules](clean-code.md) for implementation clarity and [testing rules](testing.md) for verification.

## Clients, resources, and dependencies

- Use maintained, widely adopted, well-regarded libraries suited to the protocol or integration instead of building generic clients without a concrete need. Check current evidence rather than assuming popularity proves quality.
- Select library versions with no known CVEs affecting that version, including resolved transitive dependencies. Verify against current public vulnerability data and record the check's scope and date. Do not silently waive a known CVE based on severity or presumed non-reachability; raise a conflict when no compliant version is available. A clean check is not a guarantee against undiscovered vulnerabilities.
- Configure frameworks, clients, connection pools, and dependency wiring in infrastructure or interfaces according to their responsibilities. Reuse expensive clients and services when their concurrency contract allows it. A singleton means one instance within its defined application/process lifetime, not one across a distributed deployment.
- Consider loading stable data once and using caches instead of repeating work on every method call. Define ownership, expiration, invalidation, and concurrency behavior; honor the agreed business tolerance for stale data.

## Time, resilience, and load

- Configure a shared UTC clock in infrastructure. Supply time through an explicit input or domain-compatible clock contract; avoid hidden wall-clock reads in business logic. Business timezone rules still belong to the business contract.
- Infrastructure owns timeouts, retry policies, circuit breakers, bulkheads, outbound rate limits, and recovery mechanisms. Interfaces own admission and trigger concurrency. Apply mechanisms where required by the flow, without enabling every pattern by default.
- Derive retry and recovery behavior from the agreed safety of repeating an operation. Define limits and failure behavior; technical policies must not change the meaning of a command or its outcome.
- Implement outbox persistence and dispatch in infrastructure when required by the architecture. Reusable internal libraries may encapsulate the mechanism, while preserving explicit transaction boundaries, delivery guarantees, and observable failure behavior.

## Logging and observability

- Configure logs, traces, metrics, and telemetry integrations in infrastructure and interfaces. The domain has no technical logging or telemetry dependency; adapters may observe its outcome events.
- Make a flow traceable from entry through external interactions to its outcome. Log correlation identifiers, operation, result, duration, and explicitly allowed metadata at the relevant boundaries.
- Do not log complete requests or responses by default. Log payload fields only through an explicit allowlist with suitable masking or redaction; exclude secrets, confidential data, and sensitive personal information. Apply the same rules to incoming and outgoing data and telemetry attributes.
- Select observability tools to fit the project. Examples such as OpenTelemetry, Datadog, Splunk, Jaeger, Kibana, Grafana, Prometheus, and Loki describe possible integrations, not a requirement to use them all.
