# Exercise runner boundaries

Follow [adapter tests](../../../rules/testing-adapters.md) and [fixture setup](../../../rules/testing-setup.md). Use the actual trigger, adapter or client with synthetic inputs. Show the accepted effect and a refusal that leaves the protected state intact. Keep setup in [fixtures](../fixtures/) and name the action and expected result in Given, When and Then comments.

Run `npm --prefix ai-runner run test:integration` from the checkout root with [the pinned runtime and dependencies](../../../documentation/ai-runner.md#verify-the-package). Focused commands below run from `ai-runner/`. Report skipped opt-ins separately.

Give every invocation its own mutable state, even in one file. Register cleanup on allocation. Bound waits by observable readiness, stop and join children, close handles and remove only owned paths on failure as well as success.

Use the [local history suite](review-history/AGENTS.md) for the separate Java workflow's durable review and Git evidence.
