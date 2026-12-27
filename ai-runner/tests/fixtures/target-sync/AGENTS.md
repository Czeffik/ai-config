# Task-side sync fixtures

Create separate task and main commits in a [disposable repository](repository.ts). Advance main at the writer barrier and check that stale evidence cannot authorize the old merge. The [stage helper](stage.ts) supplies synthetic receipts for sync decisions. Use the offline checker for actual execution evidence.

Run the [target sync](../../integration/target-sync/) and [conflict role](../../integration/conflict-role/) integration cases. Restrict ref writers and sentinels to the case repository. Wait for writers to exit before releasing that repository.
