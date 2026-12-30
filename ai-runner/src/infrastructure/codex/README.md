# Codex adapter verification

The [project task native probes](../../../tests/integration/codex/project-task-native.test.ts) test the native client. The supported runtime uses the digest-pinned Darwin arm64 0.180.0 binary from the locked npm dependency. The runner supplies a private model catalogue that preserves the requested model ID and exposes direct native `apply_patch` for a writer. The exact projection remains read-only except for the approved files. Shell, Code Mode, subagents and plugin tools are disabled. The native CLI advertises a Plan-mode input declaration but refuses calls in the run's Default mode. Role output cannot authorize a check or write outside the projection.

The operator's current private ChatGPT file login supplies only the access and identity token fields to the reserved attempt's private home. The runner rejects missing or unsupported login files and never uses an ambient API key. The temporary file carries no refresh token. Known exit removes the private runtime. On an uncertain exit, the projection and its `-codex` sibling stay available for owner inspection. This path requires the pinned binary and a working macOS sandbox. The synthetic probes exercise native patch containment with no login or paid calls.

See [native verification](../../../tests/integration/codex/AGENTS.md) for executable selection, offline fixtures and prerequisites.
