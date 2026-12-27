# Usage accounting

Test segmented observations, inventory, estimates and comparison eligibility with supplied evidence and the [unit guide](../AGENTS.md). Leave provider collection and import storage to integration tests.

Pair an explicitly empty planning inventory with a declared session missing its charge. Check the planning subtotal and all-in amount in each case. Treating every missing value as zero hides incomplete evidence. For replay, use the same receipt twice and separately change one amount to test conflict handling.

Use exact decimal strings. Start fresh counters and receipt lists for each case, then discard them. Keep historical estimate dates explicit.
