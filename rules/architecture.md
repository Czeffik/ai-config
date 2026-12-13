# Architecture

Apply to applications, automations, scripts and utilities. Keep project decisions in their repositories. Use [requirements](requirements.md) for behavior, [clean code](clean-code.md) within boundaries, [engineering](engineering.md) for mechanisms and [testing](testing.md) for verification. Keep each principle in its primary rule.

## Shared principles

- Prefer the simplest structure with clear responsibilities that meets agreed behavior, security and guarantees. Use domain patterns when helpful.
- Explain boundary and communication tradeoffs against actual constraints. Avoid invented scale or availability targets.
- Scope investigation and changes to the task. Respect project agreements. Raise material conflicts with these preferences before changing direction.
- Prefer Node.js with TypeScript for automation, scripts and CI/CD.

## System architecture

Read [system architecture](system-architecture.md) for service boundaries, data ownership, cloud choices or changes to delivery or recovery guarantees, even within one service.

## Application and component architecture

**Interfaces** receive triggers and deliver results. **Domain** makes decisions. **Infrastructure** performs external operations. Adapters depend on domain contracts. Logic runs on supplied data or calls ports it defines, independently of triggers, frameworks and clients.

Expose only responsibilities present. Follow project naming. A single script can use `main` for arguments, `select_expired` for decisions from supplied timestamps and filesystem functions for listing and deletion. Larger services may use `interfaces`, `domain` and `infrastructure` modules. [Verify boundaries](testing.md#architecture-tests).

### Domain

- Own commands, outcomes, business rules, validation and contracts for required data and effects. Exclude application frameworks, framework annotations, transport types, ORM models and integration SDKs. Allow the standard library and justified integration-independent calculation libraries.
- Define minimal ports in domain vocabulary, including functional interfaces where appropriate. Stay independent of provider responses, databases and protocols. Model technical concepts when explicitly required by a technical use case.
- Use services calling domain ports or functions taking collected data. Keep calculations and transitions pure where practical. No fourth layer is required.
- Run all command validation and business logic in the domain. Apply the same rules to every entry path. Check state-dependent rules against current state. Reject invalid input as soon as information permits, before prohibited effects.
- Keep authorization based on business facts, such as ownership or order state, in the domain. Enforce it on every entry path.
- Keep domain objects immutable under [transition rules](clean-code.md#state-and-side-effects). Keep logging and telemetry outside.

### Command to event

- Every business operation, including a read, takes one command and returns exactly one outcome event. Model rejection as an event. Never substitute silence, `void` or a business exception.
- The domain returns the outcome. Adapters map it to responses or publish it without coupling the domain to consumers.
- One logical outcome neither guarantees exactly-once delivery nor requires event sourcing or CQRS. Agree on transport delivery, failure and recovery behavior. Handle retries, crashes and delivery failures accordingly. Never invent outcomes when technical failure prevents completion.

### Infrastructure

- Implement domain ports. Map between domain concepts and technical requests and responses. Own databases, storage, REST/SOAP clients and broker publication (SNS, SQS, Kafka).
- Use frameworks and specialized libraries here. Follow [engineering](engineering.md) for client composition, wiring, lifetimes, caching, UTC clock setup, resilience, logging and observability. Preserve agreed staleness, retry and effect limits.

### Interfaces

- Use transport libraries or frameworks for decoding, authentication, invocation permissions, admission and concurrency across scheduler, CLI, REST, GraphQL, gRPC, MCP and message triggers.
- For business operations, map decoded input to a command, invoke the domain and map its outcome to the external contract. Keep validation and business logic out of handlers, request models and binding annotations.
- Only technical tasks or experiments without business decisions may call infrastructure directly.

## Architecture diagrams

For complete system designs or changes affecting a view, follow [C4 views and diagram checks](architecture-diagrams.md).
