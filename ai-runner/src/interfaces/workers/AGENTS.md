# Delivery workers

Follow the [interface rules](../AGENTS.md). Extend [protocol](protocol.ts) for parent and worker messages and [drain](drain.ts) for admission, capacity and shutdown. Use [delivery decisions](../../domain/coordination/delivery.ts) for claims and finishes.

For example, dispatch only after winning the durable lease. Match the epoch, event, consumer, worker, lease and handler binding. Acknowledge local work through the delivery port. Never infer safe replay from lease expiry alone or run an unverified replacement handler. Keep paused groups independent of active ones.

Check authority loss, changed handlers, replay and shutdown with [worker integration tests](../../../tests/integration/workers/).
