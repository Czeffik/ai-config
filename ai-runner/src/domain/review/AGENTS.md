# Review decisions

Extend this area for structured findings, duplicate reports, responses, rechecks and review summaries. Keep role transport outside the domain and correction scheduling in `delivery`.

Use trusted assignment and submission facts. In the structured submission, priority determines whether a finding blocks. Both Must fix and Should fix block. Keep source reports when grouping duplicates. Never clear a finding from a worker's response alone. A recheck must cover the required IDs on the new tree.

Extend the [review tests](../../../tests/unit/review/contract.test.ts) for self-review, conflicting duplicate classifications, missing responses and a reopened finding.

Use [local review history](history/AGENTS.md) for the separate Java experiment. Its snapshots have no registered receipt or commit authority.
