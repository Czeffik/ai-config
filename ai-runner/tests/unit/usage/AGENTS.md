# Project turn accounting

Follow the [unit guide](../AGENTS.md). Use exact decimal strings and supply the model, rate evidence and UTC start day in the case. Exercise missing counts, measured zeroes and invalid subsets separately. Verify that an unpriced turn leaves the total unknown and preserves the known subtotal.

Run the [usage cases](api-equivalent.test.ts) for both the estimator and turn totals. Keep provider capture in the [adapter tests](../../integration/codex/project-task.test.ts).
