# System architecture

- Prefer Kubernetes microservices in Java or Kotlin on the JVM.
- Define service responsibilities, contracts and data ownership. Give each service its own database only if needed. Never use another service's database as an integration contract.

## Delivery and recovery

- Design for asynchronous events. Consumers react independently to command outcomes. Keep domain contracts transport-independent, including for REST responses.
- Before implementation agree on relevant consistency, transactions, availability, ordering, idempotency, duplicates, timeouts, retries, partial failures, recovery and when to report success or acknowledge messages. Select patterns accordingly and record decisions locally.
- Use a transactional outbox when state changes and eventual event publication require durable coordination. Infrastructure owns it. Hide schema and broker from the domain. Agree on guarantees and verify recovery and duplicate handling.

## AWS

- Default to AWS subject to project requirements. Kubernetes remains preferred. AWS does not require serverless execution.
- Use [AWS Well-Architected](https://docs.aws.amazon.com/wellarchitected/latest/framework/welcome.html) for relevant operational, security, reliability, performance, cost and sustainability tradeoffs. Scope assessment to the task.
- Justify services against workload and deployment constraints. Check current capabilities, limits and pricing when they affect a decision. Examples impose no dependencies.
