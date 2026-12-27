# Delivery and reporting

Drive automatic and manual operations through the same [CLI fixtures](../../fixtures/delivery/AGENTS.md). Keep actor decisions, expected turns and exact HEAD visible in the case. Verify a disputed finding leaves the task paused and the old ref intact. A zero exit alone also permits a wait.

Run the [component suite](../AGENTS.md) with `AI_RUNNER_CHECKS_IMAGE` pointing to the local immutable checker image ID for live-mode scenarios. Use only the synthetic runtime. Release held cards, await all foreground and operator processes, then dispose the test root.
