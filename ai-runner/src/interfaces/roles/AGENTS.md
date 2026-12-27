# Ordinary role adapters

Follow the [interface rules](../AGENTS.md). Extend [context](context.ts) for reserved role inputs and [result](result.ts) for stopped observations. Group correction and recheck evidence in [correction](correction.ts). Keep role decisions in [coordination](../../domain/coordination/roles.ts).

For example, bind a review to a fresh thread and the independently checked candidate. Never take the candidate tree or a passing receipt from model text. Unknown exit must stay uncertain. In [reporting](report.ts), require a verified reproduction before attributing a prevented defect.

Check missing decisions, stale threads, correction IDs and unverified outcomes in [role tests](../../../tests/integration/roles/). Use the [conflict adapter](../conflict-role/AGENTS.md) for merge proposals.
