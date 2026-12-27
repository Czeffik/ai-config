# Changing the runner

Use the [package instructions](../AGENTS.md). Follow one operation from its trigger to the evidence a user can inspect.

- [Interfaces](interfaces/AGENTS.md) translate a request and present the outcome. Add an entry point when another caller needs the same capability.
- [Domain](domain/AGENTS.md) owns decisions. A new condition on accepting an existing operation belongs with the decision that enforces it. A new domain needs its own problem, vocabulary and invariants.
- [Infrastructure](infrastructure/AGENTS.md) connects ports to services. Add an adapter for a new external effect or protocol. A second implementation of an existing port should pass the same behavioral contract.

For a new step, identify its input, authorization, outcome on rejection, durable transition and restart behavior. Keep the reservation before any external effect. Bind the observation to the exact attempt before emitting the outcome. Make a subscriber safe to replay. A status query returns a result from one consistent snapshot. It starts no model, changes no state and emits no outbox event.

For example, expose the same delivery decision to manual and automatic callers through [delivery](interfaces/application/delivery.ts). A CLI-specific shortcut to an adapter could let the two modes accept different evidence. Test both entry points and the rejected path.
