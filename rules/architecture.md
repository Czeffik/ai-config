# Architecture

Scope: system design and the internal architecture of applications, automations, scripts, and technical utilities. The structural, contract, and dependency requirements below are mandatory within that scope. Explicit preferences remain defaults under the [collaboration agreement](collaboration.md); apply [requirements rules](requirements.md) when deciding behavior. A prose-only correction does not trigger architecture analysis. Keep project-specific decisions in the project's repository.

Architecture owns boundaries, responsibilities, contracts, and dependency direction. [Clean code](clean-code.md) owns implementation within those boundaries; [engineering](engineering.md) owns technical mechanisms; [testing](testing.md) owns verification. Keep each principle in its primary home.

## Shared principles

- Prefer simplicity within the required structure and contracts, never over business correctness, security, or agreed guarantees. The shortest implementation is not the overriding goal. The application model below is inspired by domain-oriented design; it does not require DDD methodology or its full set of patterns.
- Ground decisions in agreed behavior and relevant constraints. Explain the benefit and cost of boundaries and communication mechanisms without inventing scale or availability targets.
- Match the investigation to the task. A local application change does not automatically require a surrounding system redesign. Respect existing project agreements and surface material conflicts with these preferences before changing direction.

## System architecture

- Prefer microservices running on Kubernetes, with Java or Kotlin on the JVM for services. Prefer Node.js with TypeScript for automations, scripts, and CI/CD tooling.
- Define service responsibilities, contracts, and data ownership explicitly. Each service owns its database when persistence is needed; do not introduce a database merely to satisfy the structure or access another service's database as an integration contract.
- Design for asynchronous, event-driven interaction: a command produces an outcome event that consumers can react to independently. Keep the domain contract independent of transport, including when an adapter translates the result into a REST response.
- Establish relevant consistency, transaction, availability, ordering, idempotency, duplicate-handling, timeout, retry, partial-failure, and recovery requirements before implementing the affected flow. Define when success can be reported and an incoming message acknowledged.
- Select concrete distributed-system patterns based on those requirements and record the agreed decision locally. Do not defer correctness decisions until after implementation or automatically generalize a project's pattern into this library. A proposal to change a shared standard belongs in a separate, unapproved document under the requirements rules and must explain the problem, applicability, effects on other projects, and why the current rules are insufficient. Obtain explicit approval for that standard change; approval to use a pattern in one project is not such approval.
- Use a transactional outbox when a state change and its eventual event publication must be durably coordinated. Infrastructure owns the mechanism, potentially through an internal library; the domain must not know the outbox schema or broker. Agree on the actual guarantees and verify recovery and duplicate handling.

## AWS

- Use AWS as the default cloud, subject to explicit project requirements. Kubernetes remains the preferred service runtime; choosing AWS does not imply replacing it with serverless execution.
- Use [AWS Well-Architected](https://docs.aws.amazon.com/wellarchitected/latest/framework/welcome.html) to assess relevant operational, security, reliability, performance, cost, and sustainability tradeoffs. Scale the assessment to the task instead of requiring a complete audit for every change.
- Explain how selected services satisfy the actual workload and deployment constraints. Verify current service capabilities, limits, and pricing when they affect a decision. Do not turn an illustrative AWS service or tool into a mandatory dependency.

## Application and component architecture

Every application and automation must explicitly separate `domain`, `infrastructure`, and `interfaces` in its source structure, including small scripts and technical utilities. Keep each part as small as needed; do not invent business behavior to fill a directory. Frameworks and technical adapters depend on domain contracts, never the reverse.

This is a deliberate standard: predictable responsibility locations reduce the effort of reading and reviewing code and give people and agents a consistent context across the platform. Business services should be reusable across services, with a domain independent of frameworks and infrastructure. The modest cost of generating additional files is an accepted tradeoff. Directory names alone do not make a service portable: explicit domain contracts and the dependency direction below are essential.

For an existing application that does not follow this structure, do not turn a local change into an unrequested migration. Identify deviations relevant to the task and agree on the scope of adaptation before changing its architecture. Apply the target structure within that agreed scope, while respecting the project's requirements and preserving unrelated code.

Enforce these boundaries with automated architecture tests as described in [testing rules](testing.md#architecture-tests), rather than relying only on naming and review.

### Domain

- Own business commands, outcome events, business rules, validation, and the contracts for required information and effects. Use no application framework, framework annotations, transport types, ORM models, or integration SDKs. The standard library and justified integration-independent calculation libraries are allowed.
- Express ports in the domain's vocabulary, including functional interfaces where appropriate. Request only the information needed, independent of a provider's complete response, database, or protocol. An explicitly technical use case may model technical concepts when those concepts are the subject of its requirements.
- Allow both use-case services that call domain-defined ports and functions supplied with already collected data. Keep calculations and state transitions pure where practical. No mandatory fourth application layer is needed.
- Expose reusable business validation and enforce it on every domain entry path. Reject invalid input as early as the required information permits, before prohibited effects. Rules that depend on current state must be checked with that state available.
- Keep business authorization in the domain when eligibility depends on business facts, such as ownership or the current state of an order. An alternative transport must not bypass the rule.
- Keep domain objects immutable and represent transitions according to [clean-code rules](clean-code.md). Keep technical logging and telemetry outside the domain.

### Command to event

- Every business operation, including a read, consumes a command and returns exactly one outcome event. Business rejection is an event too; do not use silence, `void`, or an ordinary business exception instead of a modeled outcome.
- The domain returns the event; adapters handle its external representation and delivery. The same outcome can be translated to a response or published for independent consumers without coupling the domain to those consumers.
- One command means one logical outcome, not a promise of exactly-once message delivery. Retries, crashes, and delivery failures require the agreed infrastructure and recovery behavior; do not fabricate a business outcome when a technical failure prevents completion.
- This contract does not by itself require event sourcing or CQRS. Agree on transport-specific delivery and failure semantics when implementing the flow.

### Infrastructure

- Implement domain ports and map domain concepts to technical requests and responses. Own database and storage access, REST/SOAP clients, and publication through brokers such as SNS, SQS, and Kafka.
- Use frameworks and specialized libraries here. Own wiring and technical operation: client lifetimes, caching, UTC clock configuration, resilience, logging, and observability, following [engineering rules](engineering.md).
- Keep business limits on staleness, retries, and effects in the agreed contracts; implementing a cache or retry policy does not authorize changing business behavior.

### Interfaces

- Own triggers: schedulers, CLI, REST, GraphQL, gRPC, MCP tool calls, and incoming queue or topic messages. Use frameworks and protocol-specific libraries to receive input and map it to domain commands.
- Control admitted traffic and execution concurrency. Enforce input-format validation, authentication, and permission to invoke the operation; reuse domain validation without duplicating business rules.
- Invoke domain use-case services and map outcome events to the external contract. Direct infrastructure access is allowed for technical tasks and experiments; retain the standard three-part structure and do not use this path to bypass business rules.

## Architecture diagrams

Use Markdown with Mermaid for all four C4 levels and the supporting views below. A complete system design covers this set; local changes update affected views without forcing unrelated redesign. Use C4 terminology: an application is normally a container, while components are parts within it; a C4 container is not necessarily a Docker container.

| View | What it must explain |
| --- | --- |
| [System context](https://c4model.com/diagrams/system-context) | The system's purpose, users, and external systems. |
| [Container](https://c4model.com/diagrams/container) | Applications and data stores, their responsibilities, and communication. |
| [Component](https://c4model.com/diagrams/component) | Internal responsibilities, ports, adapters, and dependency direction within an application. |
| [Code](https://c4model.com/diagrams/code) | Relevant types, interfaces, and relationships implementing the component under discussion. |
| [System landscape](https://c4model.com/diagrams/system-landscape) | Related systems and actors across the wider scope. |
| [Dynamic](https://c4model.com/diagrams/dynamic) | Runtime command/event flows, ordering, and relevant failure paths. |
| [Deployment](https://c4model.com/diagrams/deployment) | Mapping runtime instances onto infrastructure in a named environment. |

Requiring all views is a personal documentation preference; [C4 itself permits selective use](https://c4model.com/diagrams). Follow [documentation rules](documentation.md) for presentation and maintenance. Keep system and application architecture together in this file until their size and independent use justify separate loading.
