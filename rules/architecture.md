# Architecture

Apply to applications, automations, scripts and utilities. Keep project decisions in their repositories. Use [requirements](requirements.md) for behavior, [clean code](clean-code.md) within boundaries, [engineering](engineering.md) for mechanisms and [testing](testing.md) for verification. Keep each principle in its primary rule.

## Shared principles

- Prefer the simplest structure with clear responsibilities that meets agreed behavior, security and guarantees. Use domain patterns when helpful.
- Explain boundary and communication tradeoffs against actual constraints. Avoid invented scale or availability targets.
- Scope investigation and changes to the task. Respect project agreements. Raise material conflicts with these preferences before changing direction.

## System architecture

- Prefer Kubernetes microservices in Java or Kotlin on the JVM. Prefer Node.js with TypeScript for automation, scripts and CI/CD.
- Define service responsibilities, contracts and data ownership. Give each service its own database only if needed. Never use another service's database as an integration contract.
- Design for asynchronous events. Consumers react independently to command outcomes. Keep domain contracts transport-independent, including for REST responses.
- Before implementation agree on relevant consistency, transactions, availability, ordering, idempotency, duplicates, timeouts, retries, partial failures, recovery and when to report success or acknowledge messages. Select patterns accordingly and record decisions locally.
- Project approval applies locally. To change a shared standard, submit a separate unapproved [proposal](requirements.md#shared-requirements) covering the problem, applicability, cross-project effects and gaps in current rules. Obtain explicit approval.
- Use a transactional outbox when state changes and eventual event publication require durable coordination. Infrastructure owns it. Hide schema and broker from the domain. Agree on guarantees and verify recovery and duplicate handling.

## AWS

- Default to AWS subject to project requirements. Kubernetes remains preferred. AWS does not require serverless execution.
- Use [AWS Well-Architected](https://docs.aws.amazon.com/wellarchitected/latest/framework/welcome.html) for relevant operational, security, reliability, performance, cost and sustainability tradeoffs. Scope assessment to the task.
- Justify services against workload and deployment constraints. Check current capabilities, limits and pricing when they affect a decision. Examples impose no dependencies.

## Application and component architecture

**Interfaces** receive triggers and deliver results. **Domain** makes decisions. **Infrastructure** performs external operations. Adapters depend on domain contracts. Logic runs on supplied data or calls ports it defines, independently of triggers, frameworks and clients.

Expose only responsibilities present. Follow project naming. A single script can use `main` for arguments, `select_expired` for decisions from supplied timestamps and filesystem functions for listing and deletion. Larger services may use `interfaces`, `domain` and `infrastructure` modules. [Verify boundaries](testing.md#architecture-tests).

### Domain

- Own commands, outcomes, business rules, validation and contracts for required data and effects. Exclude application frameworks, framework annotations, transport types, ORM models and integration SDKs. Allow the standard library and justified integration-independent calculation libraries.
- Define minimal ports in domain vocabulary, including functional interfaces where appropriate. Stay independent of provider responses, databases and protocols. Model technical concepts when explicitly required by a technical use case.
- Use services calling domain ports or functions taking collected data. Keep calculations and transitions pure where practical. No fourth layer is required.
- Reuse business validation on every entry path. Check state-dependent rules with current state. Reject invalid input as soon as information permits, before prohibited effects.
- Keep authorization based on business facts, such as ownership or order state, in the domain. Enforce it on every entry path.
- Keep domain objects immutable under [transition rules](clean-code.md#state-and-side-effects). Keep logging and telemetry outside.

### Command to event

- Every business operation, including a read, takes one command and returns exactly one outcome event. Model rejection as an event. Never substitute silence, `void` or a business exception.
- The domain returns the outcome. Adapters map it to responses or publish it without coupling the domain to consumers.
- One logical outcome neither guarantees exactly-once delivery nor requires event sourcing or CQRS. Agree on transport delivery, failure and recovery behavior. Handle retries, crashes and delivery failures accordingly. Never invent outcomes when technical failure prevents completion.

### Infrastructure

- Implement domain ports. Map between domain concepts and technical requests and responses. Own databases, storage, REST/SOAP clients and broker publication (SNS, SQS, Kafka).
- Use frameworks and specialized libraries here. Own wiring, client lifetimes, caching, UTC clock setup, resilience, logging and observability under [engineering](engineering.md). Preserve agreed staleness, retry and effect limits.

### Interfaces

- Receive scheduler, CLI, REST, GraphQL, gRPC, MCP and message triggers through suitable frameworks and protocol libraries. Map inputs to commands.
- Control admission and concurrency. Check format, authentication and invocation permissions. Reuse domain validation.
- Call domain services and map outcomes to external contracts. Technical tasks or experiments may call infrastructure directly. Keep decisions in script or domain logic and enforce business rules on every path.

## Architecture diagrams

Use Markdown with Mermaid. My default for complete system designs is all four C4 levels and three supporting views. Update only affected views for local changes. [C4 permits selection](https://c4model.com/diagrams). An application is usually a C4 container with components. A C4 container need not be a Docker container.

| View | Show |
| --- | --- |
| [System context](https://c4model.com/diagrams/system-context) | Purpose, users, external systems |
| [Container](https://c4model.com/diagrams/container) | Applications, stores, responsibilities, communication |
| [Component](https://c4model.com/diagrams/component) | Internal responsibilities, ports, adapters, dependency direction |
| [Code](https://c4model.com/diagrams/code) | Component types, interfaces and relationships |
| [System landscape](https://c4model.com/diagrams/system-landscape) | Wider systems and actors |
| [Dynamic](https://c4model.com/diagrams/dynamic) | Runtime command and event flows, order, failure paths |
| [Deployment](https://c4model.com/diagrams/deployment) | Instances mapped to infrastructure in a named environment |

Follow [diagram documentation](documentation.md#architecture-documentation). Keep system and application rules together until size and independent use justify splitting.
