# Task usage and estimates

For [dated API equivalents](api-equivalent.ts), use the observed model and the UTC start day. Use the requested model only when the observed model is unknown and label the fallback. Preserve the acquisition time and evidence digest of the [bundled rates](../../infrastructure/config/api-pricing.ts). An estimate does not establish an observed charge.

For example, 100 input tokens including 20 cached and 10 output tokens yield `0.000262` USD at rates of `2`, `0.1` and `10` USD per million. Output includes reasoning tokens. The Standard short-context baseline omits write surcharges, long-context uplifts and tool prices. Run `(cd ai-runner && npm exec --offline -- vitest run tests/unit/usage/api-equivalent.test.ts)` from the repository root to verify the formula, rate conflicts and UTC day boundaries.

[Turn totals](turn-totals.ts) sum observed counters and dated API estimates for project tasks. Exclude reservations and turns that never started. A failed turn can still supply usage. For example, a missing output count leaves the output total unknown while preserving the measured subtotal. Input counts can still be complete. Check these cases with the [API-equivalent tests](../../../tests/unit/usage/api-equivalent.test.ts).
