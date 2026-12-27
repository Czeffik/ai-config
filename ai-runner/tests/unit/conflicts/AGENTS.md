# Task-side synchronization

Test pinned refs, conflict decisions, evidence and recovery with supplied observations. Leave Git operations and real resolver sessions to adapter checks. Follow the [unit guide](../AGENTS.md).

Use a complete reviewed card chain when testing a missing sync review. Compare a successful two-parent intent with the same request after removing the review. An incomplete chain pauses before review matters. Verify the target ref and ordered parents separately.

Give each case its own pin history, pending checks and effect slots. For a repin, retain old evidence in that case and show why it cannot authorize the next start. Discard the history afterwards.
