# Exercise the Codex protocol

Run `node_modules/.bin/vitest run tests/integration/codex`. Use private homes and synthetic input only. After an interrupted turn verify exit before cleanup. Preserve evidence on uncertainty.

Run the [project task adapter cases](project-task.test.ts) for protocol, process custody and preparation recovery with a fake executable. The [project task native cases](project-task-native.test.ts) also require `F4_CODEX_HOST_TEST` set to the absolute native binary from this checkout's locked npm package. From the checkout root, resolve the path that matches the Node process architecture on macOS.

- `arm64` uses `ai-runner/node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex`.
- `x64` uses `ai-runner/node_modules/@openai/codex-darwin-x64/vendor/x86_64-apple-darwin/bin/codex`. On Apple silicon, run the probe with an x64 Node binary under Rosetta.

The fixture checks the binary's pinned digest, uses disposable homes, and feeds synthetic responses through IPv4 loopback. It verifies the real strict schemas, actual native file-change events and separate forbidden calls for both writer roles. It also checks the fixed diagnostic for an incomplete schema. Run this opt-in on a host that can bind loopback and apply the native sandbox. It requires no sign-in.
