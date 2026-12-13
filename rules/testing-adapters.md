# Adapter integration tests

Apply [shared testing rules](testing.md) to each affected adapter. Add unit tests only for narrowly justified cases such as complex mapping. Retain integration coverage.

## Infrastructure: integration tests

- Exercise real adapters and protocol clients against the closest practical containerized server, protocol stub or emulator. Never mock clients or adapter internals.
- Cover relevant failures and implemented mappings, persistence, caching, resilience, recovery and outbox behavior.
- For example, run the actual database engine via Testcontainers, apply schema or migrations and verify stored data and mapping through a real connection. For REST, use a protocol stub like WireMock to check requests, response mapping and failure handling.

## Interfaces: integration tests

- Exercise real triggers (HTTP, GraphQL, gRPC, MCP, messages, CLI, scheduler) with realistic inputs. Check filtering, security, validation and responses. Keep business validation in the domain. Verify its integration here.
- Mock or stub the downstream domain service or infrastructure as appropriate. Verify command, invocation count and outcome mapping. Check invalid or unauthorized inputs cause no prohibited work.
- Await readiness and observable processing with bounded timeouts. Avoid fixed sleeps. Derive counts from agreed delivery and duplicate semantics. Never assume exactly-once delivery.

**Examples of real entry paths**

- **REST** — Send HTTP requests to the running entry point using [REST Assured](https://rest-assured.io/) on the JVM or equivalent. Avoid direct controller calls.
- **Kafka** — Run a real broker via [Testcontainers](https://java.testcontainers.org/modules/kafka/), create the topic, connect the actual consumer and publish realistically serialized messages with a producer.
- **SNS/SQS** — Use [LocalStack via Testcontainers](https://java.testcontainers.org/modules/localstack/) with a queue. Add topic, subscription and queue policy for SNS-to-SQS. Connect the real consumer, publish through the relevant client and check envelope handling. Verify cloud differences in deployment.
- **MCP** — Invoke the tool through its configured transport with an MCP client. Check the mapped command and tool result.
