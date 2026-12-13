# Integration and component test setup

- Share fixture code, transport builders, stub factories and verification helpers across integration and component tests. Keep each dependency's setup and cleanup in its own file or class (e.g. WireMock, PostgreSQL, Kafka, ActiveMQ).
- Where fixture behavior varies by environment, define a small interface and select implementations by configuration (e.g. create a local record or find an existing one on a deployed service).
- Run costly setup once per suite. Share services started by the suite (e.g. one PostgreSQL container) across all classes and workers. Stop them at suite teardown.
- Tests must pass alone, in any order and in parallel. Isolate mutable state per invocation (e.g. unique database keys, Kafka topics and WireMock stub paths). Scope assertions to that invocation.
- After each test, even on failure, remove only the rows, topics, stubs and other resources it created. Never reset shared state.
- Await readiness and observable effects with bounded waits. Avoid fixed sleeps.
- For functional tests, configure the shortest reliable timeouts (e.g. 20 ms instead of 2 s). Verify actual timeout settings on deployed services.
