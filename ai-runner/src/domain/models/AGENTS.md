# Team selection

Extend `resolveTeam` for selection policy, aliases and precedence. Use the supplied configuration and [tier rules](../../../../config/agent-tiers.md). Keep provider mappings in configuration and file reads and client calls outside the domain.

Resolve tier and effort independently and retain the source of each. An explicit model can still inherit configured effort. Never replace an unavailable recommendation silently or use a preview to launch a role.

Extend the [selection tests](../../../tests/unit/models/selection.test.ts) with a partial override, an unmapped effort and a recommendation outside its scope. Check the selected values and their sources.
