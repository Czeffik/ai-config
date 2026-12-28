# Codex roles

Follow [infrastructure](../AGENTS.md). Extend protocol.ts for a wire variant and keep process limits in launcher.ts. Give a different provider its own adapter. Verify the projection and runtime, claim the exact launch before credentials and bind the thread to the attempt. Preserve artifacts until exit and durable release are verified. Never infer usage, model or effort from the prompt.

Exercise the locked SDK against a synthetic executable in [protocol tests](../../../tests/integration/codex/protocol.test.ts). Assert launch counts, malformed and interrupted streams, exit evidence and cleanup. The optional [native test](../../../tests/integration/codex/host-sandbox.test.ts) uses loopback Responses to check host restrictions.

[Local experiment launches](local.ts) prepare login status, schema and arguments before the synchronous domain admission callback. Call exec immediately after admission. For example, if preparation reaches the deadline, return with no exec and let the caller record the cancelled reservation. Exercise the boundary with an injected clock and synthetic prepared turn in the [budget integration cases](../../../tests/integration/cli/local-budget.test.ts).

The [local experiment client](local.ts) accepts the bounded submission from [local dispatch](../config/local-calls.ts). Use the requested model, prompt and response schema from that submission. Omit the reasoning option when the choice uses the client default. Passing an undefined or null value would change the client configuration. Check all isolation flags with [the local client cases](../../../tests/integration/codex/local.test.ts).
