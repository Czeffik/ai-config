# Offline checks

Follow [infrastructure](../AGENTS.md). Extend the harness for a reviewed probe. Keep container lifecycle in DockerChecker and candidate encoding in pure functions. Recheck the durable start, worker exit, recipe, checker, image and exact tree before launch. Measure exit, probe output and artifact bytes independently. Never accept printed success or issue a pass with uncertain cleanup.

Use [checker cases](../../../tests/integration/checks/offline-checker.test.ts) for admission and the [offline Docker setup](../../interfaces/application/README.md) for execution. Check isolation, spoofed passes, output limits, cancellation and scoped cleanup. Report skipped Docker cases separately.
