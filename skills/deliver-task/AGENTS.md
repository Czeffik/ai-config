# Maintaining deliver-task

Across worktrees and sessions, it is easy to carry evidence forward to a revision it never covered. Preserve the link between the reviewed plan, human implementation authorization, checked and independently reviewed increments, and the final HEAD presented for acceptance. Keep the reviewed version and decisions with the agreement. The human supplies the authorization and acceptance. [Delivery guide](../../documentation/delivery.md)

- A good change makes recovery preserve the approval record and require fresh evidence for a corrected staged tree. [Review-recovery case](../../tests/evals/cases/decisions/deliver-task/review-recovery.json)
- A bad change lets a review of the original tree authorize a commit containing the correction.
