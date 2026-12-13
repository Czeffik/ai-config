# Testing

For new or changed code, verify [requirements](requirements.md) through affected [architectural boundaries](architecture.md). Use relevant test levels. Cover all agreed business rules, scenarios, relevant input classes and boundaries. This means 100% business-case coverage. Exhaustive inputs are unnecessary. Code coverage cannot substitute. Respect project tool choices. Report missing or unavailable required checks as limitations.

## Scenario structure

- Name concrete business or technical behavior in tests and phase labels. Use [Spock-style blocks](https://spockframework.org/spock/docs/2.4/spock_primer.html#_blocks) for behavioral tests. Use native keywords where supported, otherwise language comments. Keep declarative architecture checks declarative.
- **Given** sets inputs, fixtures, state and doubles allowed at that level. **When** performs the action. **Then** checks outcomes and relevant interactions, including requests and invocation counts. Follow framework execution semantics.
- **And** groups related steps within the preceding phase, even when repeated. Repeat When/Then for successive actions in one coherent scenario. Separate unrelated scenarios.
- Example interface test labels include `// given: domain accepts`, `// when: client sends request`, `// then: response conveys acceptance`, `// and: command forwarded once`.

## Architecture tests

- In single-file scripts, inspect calls between entry, decisions and external operations. Test decisions with supplied inputs. Verify affected observable effects through the entry point.
- For package or module boundaries, automate dependency checks locally and in CI. Prefer [ArchUnit](https://www.archunit.org/userguide/html/000_Index.html) on Java or Kotlin/JVM and equivalents elsewhere.
- Check adapter placement and reject dependency cycles. Keep domain code independent of adapters, frameworks, ORM models, transport types and integration SDKs. Allow the standard library and agreed integration-independent libraries that meet [domain rules](architecture.md#domain). Allow [direct infrastructure calls](architecture.md#interfaces) for permitted technical work.

## Domain: unit tests

- Unit-test logic without application frameworks or external integrations. Unit-test frameworks are fine. Supply explicit data and required behavior through small in-memory domain port implementations.
- Cover successes, reads, rejections, validation boundaries, authorization and valid or prohibited transitions. Check one outcome per business command, including rejection events.
- Verify invalid inputs fail before prohibited effects. Early validation may reduce downstream cases. Retain every distinct rule and combination affecting behavior.

## Infrastructure: integration tests

- Exercise real adapters and protocol clients against the closest practical containerized server, protocol stub or emulator. Never mock clients or adapter internals.
- Cover relevant failures and implemented mappings, persistence, caching, resilience, recovery and outbox behavior.
- For example, run the actual database engine via Testcontainers, apply schema or migrations and verify stored data and mapping through a real connection. For REST, use a protocol stub like WireMock to check requests, response mapping and failure handling.
- Add unit tests only for narrowly justified cases such as complex mapping. Retain integration coverage.

## Interfaces: integration tests

- Exercise real triggers (HTTP, GraphQL, gRPC, MCP, messages, CLI, scheduler) with realistic inputs. Check filtering, security, validation and responses. Keep business validation in the domain. Verify its integration here.
- Mock or stub the downstream domain service or infrastructure as appropriate. Verify command, invocation count and outcome mapping. Check invalid or unauthorized inputs cause no prohibited work. Add unit tests only for narrowly justified cases alongside integration tests.
- Await readiness and observable processing with bounded timeouts. Avoid fixed sleeps. Derive counts from agreed delivery and duplicate semantics. Never assume exactly-once delivery.

**Examples of real entry paths**

- **REST** — Send HTTP requests to the running entry point using [REST Assured](https://rest-assured.io/) on the JVM or equivalent. Avoid direct controller calls.
- **Kafka** — Run a real broker via [Testcontainers](https://java.testcontainers.org/modules/kafka/), create the topic, connect the actual consumer and publish realistically serialized messages with a producer.
- **SNS/SQS** — Use [LocalStack via Testcontainers](https://java.testcontainers.org/modules/localstack/) with a queue. Add topic, subscription and queue policy for SNS-to-SQS. Connect the real consumer, publish through the relevant client and check envelope handling. Verify cloud differences in deployment.
- **MCP** — Invoke the tool through its configured transport with an MCP client. Check the mapped command and tool result.

## Component: complete business flows

- Run actual interfaces, domain and infrastructure together. Exercise public inputs and observe responses, events and external effects without domain mocks or internal interaction assertions.
- Keep a small representative set including critical rejections or failures. Use it as primary regression protection during refactoring. Keep detailed cases at lower levels.
- Design reusable data and transport builders, domain fixtures, service stubs and verification helpers from the start. Reuse them without duplication or oversized shared fixtures. Add scenario-specific data and behavior as needed. Retain observable assertions.

## Deployed environments: end-to-end and acceptance tests

- Run a few targeted happy paths on real services for differences local containers, stubs and emulators cannot establish. Report unverified properties.
- Reuse component steps and assertions. Configure endpoints, clients, credentials and setup per environment.
- Retain local failure and edge cases. Emulators cannot prove cloud behavior. Deployed happy paths cannot establish all recovery guarantees.
