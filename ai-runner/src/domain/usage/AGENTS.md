# Usage accounting

Extend these calculations for segment reconciliation, historical estimates and totals over declared inventory. Keep provider parsing, private export and storage in adapters. Budget admission belongs in `delivery`.

Count an identical receipt once. For cumulative observations use the last total in each epoch. Preserve unknown charges separately from the known subtotal. Never infer a zero charge from missing evidence or count an estimate as an observed charge. Imported usage grants no authority to run work.

In the [accounting tests](../../../tests/unit/usage), replay a receipt, change its amount, cross an epoch and omit a declared segment. Assert exact decimal totals and which totals remain unknown.
