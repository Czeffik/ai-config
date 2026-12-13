# Architecture decision records

Apply the [ADR criteria](documentation.md#maintenance-and-decision-records) before proposing a record.

- Reuse suitable records. Describe problem, approach, reasons and consequences. Link requirements.
- Preserve historical decisions, approvals and verification. Mark superseded records with a brief note and current link.
- RFCs and HLDs are separate deliverables when needed. Apply clarity and accuracy rules without imposing ADR structure.

| Change | Update | When to propose an ADR |
| --- | --- | --- |
| Timeout | Configuration or contract | Lasting failure or latency policy with unclear consequences |
| Event delivery | Guarantees and recovery | Consistency, duplication or delivery tradeoffs need explanation |
| Database | Design, operations and affected capabilities or contracts | Durable storage choice and consequences remain unexplained |
| File move within one responsibility | Paths and links | Move alone needs only a change description |
