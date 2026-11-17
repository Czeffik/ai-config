---
name: implement-change
description: Implement features, fix bugs, or refactor executable code and tests. Use for requested code changes, including implementation based on an RFC or HLD; not for design-only discussion.
---

# Implement a change

Read [engineering preferences](../../rules/engineering.md) before planning or editing. Resolve references against this skill's real source directory, following symlinks.

## Workflow

1. Read project instructions and inspect the affected behavior, callers, and existing tests. Identify the actual business requirement and any ambiguity that changes the outcome.
2. Propose the smallest suitable implementation plan. Include scope, relevant test levels, documentation, and the definition of done. Follow the global approval rule; an existing approved plan remains valid.
3. Implement the approved behavior. Keep methods focused and business logic separate from external dependencies. Refactor only the touched area when needed to meet the agreed quality.
4. Add and run the relevant unit, integration, and component or functional tests. Use Testcontainers for suitable adapter integrations in line with the project setup.
5. Update affected documentation. Load [documentation preferences](../../rules/documentation.md) only for a substantial documentation phase.
6. Read and perform [independent review](../../rules/review.md), address valid findings, and rerun affected checks.

## Result

Summarize implemented requirements, relevant changes, test results, documentation updates, review status, and remaining limits. Do not introduce unrequested features or treat a design document as approval to implement it.
