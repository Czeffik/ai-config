---
name: write-rfc
description: Draft or revise a Request for Comments that proposes a technical change and seeks a decision. Use when an RFC deliverable is requested; not for implementing an accepted RFC or general architecture discussion.
---

# Write an RFC

Read [architecture preferences](../../rules/architecture.md) and [documentation preferences](../../rules/documentation.md). Resolve references against this skill's real source directory, following symlinks.

## Workflow

1. Establish the decision being requested, the problem, the audience, known constraints, and the current decision status. Use the project's RFC template when available.
2. Ground the proposal in requirements and current-system evidence. Separate assumptions from facts and goals from non-goals.
3. Explain the proposed approach and credible alternatives using comparable criteria. Include tradeoffs and why the recommendation fits the requirements.
4. Cover compatibility, rollout, migration, operational consequences, risks, and validation to the extent relevant to the proposal.
5. State the questions reviewers must resolve. Keep the RFC in a proposed or draft state until there is evidence of acceptance.
6. Read and perform [independent review](../../rules/review.md) before handing off a substantial RFC.

## Suggested structure

Adapt to the project and scope: status and decision sought; context and problem; goals and non-goals; proposal; alternatives and tradeoffs; rollout and validation; risks and open questions.

## Result

Deliver a decision-ready proposal with evidence and explicit uncertainty. Do not fabricate consensus, prescribe an implementation schedule without support, or begin implementation as part of writing the RFC.
