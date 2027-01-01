# Codex roles

Follow [infrastructure](../AGENTS.md). Use [protocol decoding](protocol.ts) for events and token counters. Never infer actual settings from the prompt.

[ChatGPT arguments](chatgpt-exec.ts) select the approved model, effort and login method. Keep the tool permissions with the task role.

[Local project tasks](project-task.ts) use the pinned native package and a fresh CLI turn in the owned projection. Roles receive approved context and governing guidance in the prompt. Writers use the native `apply_patch` tool with a read-only projection and exact writable-file entries. For example, a corrector can edit an approved test but cannot start its suite or change its pinned instructions. The runner collects the candidate itself and owns Git and check execution.

Keep the response schema, precise tool catalogue, runtime state and temporary file login in the reserved projection's private `-codex` sibling. The [runtime](project-task-runtime.ts) verifies the native binary and launches with a private home. When updating the Codex dependency, verify the executable in each supported locked package and rerun native containment probes for each architecture. The [launcher](project-task-launcher.ts) stops and reaps the native group on runner interruption. Bound both subprocess streams, retain known counters on failure and use fixed diagnostics. Ambiguous exit leaves the caller's reservation pending and preserves the projection and scratch evidence. Run the [offline Codex integration cases](../../../tests/integration/codex/AGENTS.md) for wire and native containment proof.

Codex requests strict structured output. Require every property in the implementer and corrector response schemas, including nullable `guidanceIssue`, nullable `incomplete` and the corrector's nullable `support`. Local validation accepts historical omissions. An outstanding writer omission requires an explicit completion report and measured correction. If the provider rejects the schema, report the fixed diagnostic alongside any confirmed leftover process warning.
