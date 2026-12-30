# Usage accounting

Extend these calculations for segment reconciliation, historical estimates and totals over declared inventory. Keep provider parsing, private export and storage in adapters. Budget admission belongs in `delivery`.

Count an identical receipt once. For cumulative observations use the last total in each epoch. Preserve unknown charges separately from the known subtotal. Never infer a zero charge from missing evidence or count an estimate as an observed charge. Imported usage grants no authority to run work.

In the [accounting tests](../../../tests/unit/usage), replay a receipt, change its amount, cross an epoch and omit a declared segment. Assert exact decimal totals and which totals remain unknown.

For [dated API equivalents](api-equivalent.ts), use reconciled counters and an immutable Standard short-context USD rate for the verified attempt's UTC start day and model. Keep the date, acquisition time and evidence fingerprint in the rate record. Use the requested model only when the observed model is unknown and label the fallback. Preserve unavailable segments in partial totals. Rate acquisition, evidence verification and binding are adapter responsibilities. Keep the historical estimator for its original evidence.

For example, 100 input tokens including 20 cached and 10 output tokens yield `0.000262` USD at rates of `2`, `0.1` and `10` USD per million. Output includes reasoning tokens. The Standard short-context baseline omits write surcharges, long-context uplifts and tool prices. Run `(cd ai-runner && npm exec --offline -- vitest run tests/unit/usage/api-equivalent.test.ts)` from the repository root to verify the formula, rate conflicts and mixed-day totals.

[Turn totals](turn-totals.ts) sum observed counters and dated API estimates for project tasks and Java experiments. Exclude reservations and turns that never started. A failed turn can still supply usage. For example, a missing output count leaves the output total unknown while preserving the measured subtotal. Input counts can still be complete. Check these cases with the [API-equivalent tests](../../../tests/unit/usage/api-equivalent.test.ts).
