---
name: explore-architecture
disable-model-invocation: true
description: Use when asked to explore architecture options for a system or change and write a design with the necessary diagrams in project documentation.
---

# Explore architecture

Resolve links from each file's real directory through symlinks. Follow [collaboration](../../rules/collaboration.md) and its reading map in the target project. Limit changes to design documentation and diagrams. Do not implement a solution, run a prototype, provision resources or change an environment.

## Frame the decision

Identify the question, affected scope, [agreed requirements](../../rules/requirements.md) and choices already made. Trace the relevant paths through the current system using contracts, code, measurements and existing design records. Cite the sources that establish each constraint. Distinguish observed behavior, assumptions and proposed changes.

## Compare options

Compare feasible alternatives, including keeping the current design where useful, against the same constraints and workload. Show why an option fails a binding requirement before comparing preferences. Respect an explicit choice and explore the decisions it leaves open.

Trace a representative operation and relevant failures through each material difference in [responsibilities and dependencies](../../rules/architecture.md). Explain who owns the data and effects, how participants communicate and how the design meets its guarantees. Quantify consequential tradeoffs where evidence permits. Show which assumptions could reverse the recommendation and what evidence would resolve them.

Recommend an option with its costs and limitations. Raise consequential open decisions with the user. Continue documenting independent conclusions and explain which parts depend on each answer.

## Write and verify the design

Always write the design and necessary diagrams in the target project's [documentation](../../rules/documentation.md). Update the existing design or create a discoverable document in the project's usual location. Link the evidence and prior rationale. Keep proposals and open questions separate from settled decisions. Preserve earlier approvals and their scope.

Apply the [C4 views and diagram checks](../../rules/architecture-diagrams.md) for a complete system design or just the affected views for a local change. Use Mermaid in Markdown. Check names, boundaries, relationship directions and failure paths against the written design. Check new or edited diagrams in the target renderer. Identify any view whose rendering remains unverified.

Apply [review scope](../../rules/review-scope.md) before handoff. When independent review applies, follow [review](../../rules/review.md) with the shared reviewer settings and verify material corrections on the revised design.

Finish when the project documentation contains the design and necessary diagrams, the comparison explains the recommendation against agreed constraints, and each open decision, check and applicable review has a recorded outcome or gap. Report the document paths, recommendation, open questions and verification results. If blocked, identify what remains unwritten or unverified, the affected choices and the access, evidence or decision needed to continue.
