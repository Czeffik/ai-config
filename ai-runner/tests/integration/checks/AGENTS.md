# Check offline execution

[Direct project gates](project-gate.test.ts) exercise the local-only Docker
adapter. From `ai-runner/`, use
`AI_RUNNER_CHECKS_DOCKER=1 node_modules/.bin/vitest run tests/integration/checks/project-gate.test.ts`
with the [approved image](../../../../documentation/ai-runner.md#rehearse-a-delivery-offline)
and the operating-system account's local Docker socket. No other image or
socket override is used by this test. The tests verify a read-only bind, private
scratch, an independent probe, forged success, bounded diagnostics, a conflicting
reservation, and cleanup after cancellation with a live descendant. Without
Docker opt-in, run the preflight validation cases with the same command.
