# Codex roles

Follow [infrastructure](../AGENTS.md). Extend protocol.ts for a wire variant and keep process limits in launcher.ts. Give a different provider its own adapter. Verify the projection and runtime, claim the exact launch before credentials and bind the thread to the attempt. Preserve artifacts until exit and durable release are verified. Never infer usage, model or effort from the prompt.

Exercise the locked SDK against a synthetic executable in [protocol tests](../../../tests/integration/codex/protocol.test.ts). Assert launch counts, malformed and interrupted streams, exit evidence and cleanup. The optional [native test](../../../tests/integration/codex/host-sandbox.test.ts) uses loopback Responses to check host restrictions.

[ChatGPT arguments](chatgpt-exec.ts) select the approved model, effort and login method. Keep the tool permissions with the task role.

[Local project tasks](project-task.ts) use the pinned native package and a fresh CLI turn in the owned projection. Roles receive approved context and governing guidance in the prompt. Writers use the native `apply_patch` tool with a read-only projection and exact writable-file entries. For example, a corrector can edit an approved test but cannot start its suite or change its pinned instructions. The runner collects the candidate itself and owns Git and check execution.

Keep the response schema, precise tool catalogue, runtime state and temporary file login in the reserved projection's private `-codex` sibling. The [runtime](project-task-runtime.ts) verifies the native binary and launches with a private home. The [launcher](project-task-launcher.ts) stops and reaps the native group on runner interruption. Bound both subprocess streams, retain known counters on failure and use fixed diagnostics. Ambiguous exit leaves the caller's reservation pending and preserves the projection and scratch evidence. Run the [offline Codex integration cases](../../../tests/integration/codex/AGENTS.md) for wire and native containment proof.
