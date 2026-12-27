# Conflict role

Follow the [interface rules](../AGENTS.md). Extend [the role adapter](index.ts) for conflict input or result changes. Keep clarification lookup in [decision context](decision-context.ts) and dispatch in [target sync](../target-sync/conflict.ts).

For example, bind the read-only request to its reservation, exact hunks, pinned history and verified owner answers. An empty verified answer list is valid. Never use an unavailable lookup as an empty list. Recheck current authority and the UTF-8 output limit on restored results. A proposal still needs independent observation and a domain decision.

Exercise missing evidence, stale inputs, invalid edits and owner questions in [conflict role tests](../../../tests/integration/conflict-role/).
