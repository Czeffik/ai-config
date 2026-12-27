# Assembled CLI flows

Follow the [flow rules](../../../rules/testing-flows.md). Exercise public actions through the built CLI and inspect returned evidence, files and Git history. For example, prove a stale approval leaves both refs unchanged. A domain call with a mock lookup belongs in a unit case.

Run `npm --prefix ai-runner run test:component` from the checkout root. Check [image setup](../../src/interfaces/application/README.md) and [distribution prerequisites](distribution/AGENTS.md). Use one private workspace per scenario. Finish its processes before removing that workspace, even after a failed assertion.
