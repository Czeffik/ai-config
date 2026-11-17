---
name: write-hld
description: Draft or revise a High-Level Design describing a system solution, responsibilities, interfaces, and flows. Use when an HLD deliverable is requested; not for code implementation or an RFC seeking a decision.
---

# Write an HLD

Read [architecture preferences](../../rules/architecture.md) and [documentation preferences](../../rules/documentation.md). Resolve references against this skill's real source directory, following symlinks.

## Workflow

1. Establish the system scope, audience, business requirements, constraints, and design status. Read accepted decisions or an RFC when supplied; an RFC is not a prerequisite.
2. Describe the system context, component responsibilities, boundaries, dependencies, interfaces, and data ownership.
3. Trace the important interactions and data flows. Use diagrams when they make relationships clearer, keeping them consistent with the prose.
4. Address relevant quality attributes, failure handling, deployment, observability, security boundaries, and migration. Mark unknown targets explicitly.
5. Keep the detail sufficient to align implementation without inventing low-level classes or methods. Clearly distinguish accepted decisions from proposed choices and unresolved questions.
6. Read and perform [independent review](../../rules/review.md) before handing off a substantial HLD.

## Suggested structure

Adapt to the project and scope: purpose and status; requirements and constraints; system context; components and responsibilities; interfaces and data flows; operational design and quality attributes; rollout; risks and open questions.

## Result

Deliver a coherent description of the intended or existing solution, traceable to requirements. An HLD can document a proposal; its existence does not imply design acceptance or permission to implement.
