# Direct project checks

Use [the direct project gate](project.ts) with a durable reservation and a
private read-only projection of the exact candidate. Keep the approved suite
probe separate from the candidate's primary command. Require the exact probe
observation as described in [the adapter guide](README.md#direct-project-gates).
Use [the direct isolation cases](../../../tests/integration/checks/project-gate.test.ts)
to verify projection integrity, separate scratch, unsupported reservations,
denied access, timeout, cancellation and scoped container removal.
