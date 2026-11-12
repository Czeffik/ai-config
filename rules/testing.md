# Testing

Scope: verification of created or changed code and its agreed architecture. Apply the standards for the boundaries affected by the task; this is not a demand to run every test level for every change. Preferred libraries and tool examples can follow project choices. Missing or unavailable required checks remain disclosed limitations, not successful results.

Verify the agreed [requirements](requirements.md) through the boundaries defined by [architecture](architecture.md). Cover all agreed business rules, scenarios, relevant input classes, and boundaries. This is 100% business-case coverage, not a claim to enumerate every possible input or a substitute code-coverage percentage.

## Scenario structure

- Write behavioral tests as concrete business or technical scenarios using Given/When/Then structure inspired by [Spock's blocks](https://spockframework.org/spock/docs/2.4/spock_primer.html#_blocks). Use native block keywords when supported; otherwise mark the phases with comments in the language's comment syntax.
- **Given** prepares the scenario: input objects, fixtures, state, and any mocks or stubs allowed at that test level. **When** performs the business or technical action. **Then** verifies its outcome and relevant interactions, such as requests sent to a stub server and expected invocation counts.
- **And** extends the preceding phase. Use it to separate meaningful groups, such as setup for two external APIs or separate assertions about the result and external effects. Repeated `and` sections retain the phase they extend; they do not start a new action phase.
- Allow sequences such as `given -> and -> when -> then -> and -> and -> when -> then -> when -> then` when they describe one coherent scenario with several actions and observed outcomes. Keep unrelated scenarios separate rather than hiding several independent tests in one sequence.
- Describe the behavior in test names and phase labels. Keep setup, actions, and assertions distinguishable; phase markers alone do not make a test a meaningful scenario. These conventions do not authorize mocks forbidden by the test-level rules below or replace declarative architecture checks with artificial business scenarios.

For example, an interface integration test in a language without native blocks can use comments such as `// given: the domain service returns an accepted outcome`, `// when: the client sends the request`, `// then: the response represents that outcome`, and `// and: the expected command was forwarded once`. A second `when`/`then` pair may describe the next action in the same scenario when the requirements call for it. Respect the test framework's execution semantics when configuring and verifying interactions.

## Architecture tests

- Enforce the agreed source boundaries and dependency direction with automated architecture tests. Prefer [ArchUnit](https://www.archunit.org/userguide/html/000_Index.html) for Java and Kotlin/JVM; use equivalent dependency checks for other languages.
- Verify that domain code does not depend on `interfaces`, `infrastructure`, application frameworks, framework annotations, ORM models, transport types, or integration SDKs. Allow the standard library and the agreed integration-independent libraries.
- Check placement of entry adapters and integration implementations in their respective parts and reject dependency cycles between the three parts. Preserve the explicitly allowed direct use of infrastructure by interfaces for technical tasks; do not apply a preset architecture model that forbids an agreed dependency.
- Run these checks in normal local verification and CI, with violations failing the checks. They are structural tests, separate from the behavioral unit/integration split below; they do not replace business-scenario tests.

## Domain: unit tests

- Test domain logic with unit tests, without starting an application framework or connecting to external integrations. Unit-test frameworks are allowed. Use small in-memory implementations of domain ports to supply explicit data and reproduce required behavior.
- Cover successful outcomes, reads, business rejection, validation boundaries, authorization rules, and state transitions. Verify the one-command/one-outcome contract, including rejection events.
- Exercise invalid input and prohibited transitions as well as valid paths. Verify rejection before prohibited effects. Early validation limits downstream cases but does not justify omitting distinct rules or combinations that affect behavior.

## Infrastructure: integration tests

- Exercise real adapter code and protocol clients against the closest practical representation of the dependency: actual servers in containers, protocol-level stub servers, or service emulators. Examples include Testcontainers, WireMock, Kafka, and LocalStack.
- Do not mock integration clients or adapter internals in these tests. A stub server responding through the actual protocol is allowed; a mocked client bypassing that protocol does not verify the integration.
- Cover request/response mapping, persistence, caching, resilience, recovery, and outbox behavior where implemented. Include relevant failure paths, not only connectivity or successful responses.
- Do not add unit tests by default. A narrowly justified exception, such as a complex mapper benefiting from precise isolated cases, is allowed; it does not replace verification at the integration boundary.

For example, start the application's database engine in a Docker container through Testcontainers, apply the actual schema or migrations, and call the real persistence adapter. Verify stored data and mapping through a real connection. For a REST client, exercise the real client against a protocol-level stub server such as WireMock and verify requests, response mapping, and relevant failure handling.

## Interfaces: integration tests

- Exercise the real entry mechanism using suitable clients: HTTP/GraphQL/gRPC requests, MCP tool calls, broker clients publishing messages, CLI invocation, or scheduler triggers. Use realistic transport payloads and verify filtering, security, validation, and response behavior.
- Mock or stub the invoked domain service or infrastructure boundary as appropriate. Verify the forwarded command, invocation count, and mapping of outcome events; invalid or unauthorized input must not trigger prohibited work.
- Keep business validation in the domain and reuse it. Interface tests check its integration into the entry path; domain tests establish the business rule itself.
- Do not add unit tests by default. Allow only narrowly justified exceptions of the same kind as for infrastructure.

Examples of exercising the actual entry adapter:

- REST: start the application's HTTP entry point and use [REST Assured](https://rest-assured.io/) on the JVM, or an equivalent HTTP client, to send a request over HTTP. Verify the command forwarded to the mocked domain service and the response mapped from its event; do not invoke the controller method directly.
- Kafka: start a real broker through [Testcontainers](https://java.testcontainers.org/modules/kafka/), create the topic, and connect the application's actual consumer. Publish a realistically serialized message with a Kafka producer and verify the forwarded domain command and expected invocation count.
- SNS/SQS: start [LocalStack through Testcontainers](https://java.testcontainers.org/modules/localstack/), create the required queue and, for an SNS-to-SQS flow, the topic, subscription, and queue policy. Connect the application's actual consumer and publish using the SNS or SQS client for the path being tested. Verify the expected envelope handling, command mapping, and invocation count. LocalStack emulates AWS; deployed tests cover relevant differences.
- MCP: use an MCP client to invoke an exposed tool through the configured transport, then verify command mapping and the tool result. Apply the same separation between the real entry adapter and the mocked domain service.

Wait for asynchronous readiness and observable processing with a bounded timeout instead of fixed sleeps. Expected invocation counts must reflect the scenario's agreed delivery and duplicate-handling semantics, not an assumed exactly-once transport guarantee.

## Component: complete business flows

- Run the actual interfaces, domain, and infrastructure together. Exercise public inputs and verify observable outputs, including outcome events, responses, and relevant external effects. Keep these tests practically black-box; do not mock the domain or assert internal class interactions.
- Maintain a relatively small set of representative business flows, including critical rejection or failure outcomes. These are the primary regression protection for observable behavior during refactoring; lower-level tests retain detailed case coverage.
- Reuse data builders, domain fixtures, transport request/message builders, external-service stubs, and result-verification helpers developed for lower-level tests. Create these helpers for reuse when introducing them.
- Avoid duplicating existing fixtures or stub definitions. A component scenario may add data or behavior it actually needs and retain its own observable assertions; do not force unrelated tests into one oversized fixture.

## Deployed environments: end-to-end and acceptance tests

- Verify integration differences that local containers, stubs, or emulators cannot establish against real deployed services. Use a small number of targeted happy paths for end-to-end or acceptance verification; report properties these paths do not establish.
- Make component scenarios reusable against different environments through configuration of endpoints, clients, credentials, and test setup. Keep business steps and assertions shared instead of rewriting the scenario for an environment.
- Keep local failure and edge-case tests even when a scenario also runs against a deployed environment. Passing an emulator test does not prove cloud-specific behavior, and a deployed happy path does not prove every recovery guarantee.
