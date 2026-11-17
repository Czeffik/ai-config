---
name: explore-architecture
description: Analyze system architecture, discuss boundaries, and compare design options. Use for architectural exploration or recommendations in conversation; use dedicated skills when an RFC or HLD document is requested.
---

# Explore architecture

Read [architecture preferences](../../rules/architecture.md). Resolve references against this skill's real source directory, following symlinks.

## Workflow

1. Identify the business problem and the question to answer. Inspect relevant project decisions and system evidence when available.
2. Separate known constraints from assumptions. Ask only for missing information that would materially change the analysis.
3. Compare viable approaches against the same criteria, including the smallest reasonable change to the current system.
4. Explain the tradeoffs and give a recommendation when the evidence supports one. Describe what additional evidence could change it.
5. For a substantial recommendation intended to guide implementation, read and perform [independent review](../../rules/review.md). Ordinary exploratory discussion can use self-review.

## Result

Provide a proportionate comparison, recommendation or open options, and unresolved questions. Stay in discussion unless an artifact is requested. Do not create an RFC, HLD, or code change merely because architecture is being discussed.
