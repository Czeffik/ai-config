# Offline checker inputs

Build fresh candidate bytes with [refund.ts](refund.ts). Bind executable modes and the expected artifact to the exact Git tree. A false PASS with the wrong digest should fail. Copying the observed digest into the expected value would hide that error.

Run `npm --prefix ai-runner run test:docker` from the checkout root with `AI_RUNNER_CHECKS_DOCKER=1` and the [reviewed local image](../../../../documentation/ai-runner.md#rehearse-a-delivery-offline). Share the image only. Check cleanup of the recorded container IDs and remove the test repository. Never prune the daemon.
