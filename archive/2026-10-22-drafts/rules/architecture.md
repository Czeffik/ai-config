# Architecture preferences

- Start with the business problem, current system, constraints, and the decision or explanation needed.
- Separate observed implementation, accepted decisions, proposed changes, assumptions, and open questions.
- Follow project architecture and existing decisions unless the task explicitly considers changing them.
- Explain responsibilities, boundaries, dependencies, contracts, and data ownership. Apply object-oriented or functional design where it clarifies those responsibilities; do not prescribe a pattern without a concrete need.
- Compare viable options against the same relevant criteria. Consider a minimal change to the current system alongside new approaches.
- Explain tradeoffs in maintainability, operational complexity, reliability, performance, cost, and delivery effort where they affect the decision.
- Consider failure handling, compatibility, rollout, and migration when the proposal changes an existing system.
- Use measurable non-functional requirements when available. Label missing targets as unknown; do not invent throughput, latency, cost, or availability figures.
- Recommend the smallest design that meets the stated needs. Keep speculative future extensions separate.
- Use a diagram when it clarifies boundaries or flows. Keep diagrams consistent with the written design.
- A recommendation or completed design document is not implementation approval. Record decision status accurately and leave acceptance to the appropriate decision maker.
