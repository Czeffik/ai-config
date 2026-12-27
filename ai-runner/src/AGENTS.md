# Changing the runner

Use the [package instructions](../AGENTS.md). Follow one operation from its trigger to the evidence a user can inspect.

- [Interfaces](interfaces/AGENTS.md) translate a request and present the outcome. Add an entry point when another caller needs the same capability.
- [Domain](domain/AGENTS.md) owns decisions. A new condition on accepting an existing operation belongs with the decision that enforces it. A new domain needs its own problem, vocabulary and invariants.
- [Infrastructure](infrastructure/AGENTS.md) connects ports to services. Add an adapter for a new external effect or protocol. A second implementation of an existing port should pass the same behavioral contract.

For a new step, identify its input, authorization, outcome on rejection, durable transition and restart behavior. Keep the reservation before any external effect. Bind the observation to the exact attempt before emitting the outcome. Make a subscriber safe to replay. A status query returns a result from one consistent snapshot. It starts no model, changes no state and emits no outbox event.

For example, expose the same delivery decision to manual and automatic callers through [delivery](interfaces/application/delivery.ts). A CLI-specific shortcut to an adapter could let the two modes accept different evidence. Test both entry points and the rejected path.

## Keep the operation readable

Use the same flow in a class method and a free function. A reader should be able to follow the successful path without expanding validation details.

1. Group the input checks for one operation in a named step such as `validateClaimInput`. Return typed data or the existing refusal. One schema can serve as the entire validator. Keep format decoding in the adapter and business validation in the domain.
2. Make the decision from validated facts. Name policies by what they decide. Keep precedence, replay and authorization visible. If a read supplies new evidence, validate it where it first becomes available.
3. Apply an authorized change through the owning port and return one immutable outcome. A pure calculation or query can return directly. Recheck mutable facts under the transaction that consumes them.

For example, reject a malformed claim before a repository lookup. Check the actual owner when loading the claim, then compare the version again before recording the event. Sending the raw command straight to a writer or trusting the earlier version at commit time breaks this flow.

Use [architecture checks](../scripts/AGENTS.md) to catch inline schema calls and exercise both the success and refusal paths. Avoid a universal validator, a base class per step or pass-through methods that add no decision or useful name.
