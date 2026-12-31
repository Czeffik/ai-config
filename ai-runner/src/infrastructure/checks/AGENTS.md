# Direct project checks

Reuse the same local account, Docker client, daemon and pinned image checks in
[readiness and launch](project.ts). Readiness inspects Docker before a writing
session and needs only the approved image ID and timeout. Keep readiness
refusals typed and use fixed diagnostics. Confirm client directory cleanup
before returning a refusal from an inspection. For example, an absent pinned
image can stop model dispatch or settle a reserved launch as `notStarted`. The
caller verifies and removes its projection before passing a launch refusal to
the workflow. Keep the reservation pending after an uncertain create, a probe
lookup failure or unverified cleanup.

Use [the direct project gate](project.ts) with a durable reservation and a
private read-only projection of the exact candidate. Keep the approved suite
probe separate from the candidate's primary command. Require the exact probe
observation as described in [the adapter guide](README.md#direct-project-gates).
Use [the direct isolation cases](../../../tests/integration/checks/project-gate.test.ts)
to verify readiness, launch refusals, scoped client cleanup, projection
integrity, separate scratch, conflicting reservations, denied access, timeout,
cancellation and scoped container removal.
