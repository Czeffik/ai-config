# Assembled CLI flows

Follow the [flow rules](../../../rules/testing-flows.md). Exercise public actions through the built CLI and inspect returned evidence, files and Git history. For example, prove a stale approval leaves both refs unchanged. A domain call with a mock lookup belongs in a unit case.

Run `npm --prefix ai-runner run test:e2e` from the checkout root for the mandatory timed suite. For a single file, change into `ai-runner/` and run `node_modules/.bin/vitest run tests/component/delivery/project-task.test.ts`. Adding a file path to `test:component` still selects the entire component directory. Check for skipped image-dependent cases in a focused run. Check [image setup](../../../documentation/ai-runner.md#rehearse-a-delivery-offline) and [distribution prerequisites](distribution/AGENTS.md). Use one private workspace per scenario. Finish its processes before removing that workspace, even after a failed assertion.
