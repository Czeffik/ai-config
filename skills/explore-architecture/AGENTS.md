# Maintaining explore-architecture

An architecture choice can look viable until its workload, constraints and failure paths are applied together. Keep the deliverable a documented decision the owner can make, with a recommendation grounded in comparable evidence and diagrams checked on the handoff revision. Keep provisioning and prototyping outside the design assignment. [Diagram standards](../../rules/architecture-diagrams.md)

- A good change compares recovery under the shared production feed limit and ongoing arrivals, then shows which pending requirement would change eligibility. [Feed-recovery case](../../tests/evals/cases/decisions/explore-architecture/feed-recovery.json)
- A bad change uses an unthrottled lab result to justify production capacity or credits the revised diagram with rendering evidence from an earlier version.
