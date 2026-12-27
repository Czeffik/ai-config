# Test a decision

Follow the [suite guide](../AGENTS.md) and [domain rules](../../src/domain/AGENTS.md). Use supplied observations and a fresh in-memory port per case. Keep external effects in integration tests. The architecture checker uses a private fixture directory and removes it in `finally`.

Start with a command that succeeds. Change one fact, then check the specific outcome and any forbidden writes. A malformed plan cannot prove a store conflict. Keep expected evidence in the test and repeated construction in fixtures. Use [scenarios](scenarios/AGENTS.md) for interactions across decisions.

From the repository root run `npm --prefix ai-runner run test:unit`. Confirm the changed case ran. For overlapping calls, keep each case’s intent history local so another case cannot clear it.
