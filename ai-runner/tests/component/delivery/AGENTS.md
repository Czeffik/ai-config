# Delivery and reporting

Drive automatic and manual operations through the same [CLI fixtures](../../fixtures/delivery/AGENTS.md). Keep actor decisions, expected turns and exact HEAD visible in the case. Verify a disputed finding leaves the task paused and the old ref intact. A zero exit alone also permits a wait.

Run the [component suite](../AGENTS.md) with `AI_RUNNER_CHECKS_IMAGE` pointing to the local immutable checker image ID for live-mode scenarios. Use only the synthetic runtime. Release held cards, await all foreground and operator processes, then dispose the test root.

[The offline demo case](offline-demo.test.ts) shares the scripted refund fixture and compiled CLI with the ordinary component suite. Without `AI_RUNNER_DEMO_SCENARIO`, it runs disposable acceptance and rejection cases when the local image is configured. The `bin/ai-runner-demo` launcher selects one retained case with `AI_RUNNER_DEMO_SCENARIO=correction` or `blocked`. Read its generated `README.md` for the exact commands and receipt IDs. The retained case stops before owner acceptance. If a retained case fails after preparing the fixture, inspect its private directory before retrying.
