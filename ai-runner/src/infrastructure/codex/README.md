# Codex adapter verification

The adapter exercises the pinned Codex SDK 0.180.0 against a synthetic CLI subprocess. It starts a fresh thread for an input that includes the reservation, role, approved profile, candidate identity, and scoped task context. A trusted thread binding connects the SDK thread to the runner session and reserved attempt. Structured role output and protocol evidence travel separately. A candidate or review still requires the ordinary independent evidence gates.

The bridge bounds the subprocess streams before the SDK buffers them, observes the owned process group, and retains per-attempt artifacts until exit and durable disposition are established. Interrupted attempts require reconciliation before cleanup. Usage comes from the original protocol counters so SDK defaults cannot fill in unreported values. Effective model and effort are unknown on this SDK stream.

From the repository root, use the pinned Node version and installed package dependencies.

```sh
npm --prefix ai-runner run test:integration
npm --prefix ai-runner run check
```

The native probes are opt-in. Set `F4_CODEX_HOST_TEST` to the absolute path of the locked native Codex CLI 0.180.0. Run the command on an authorized local host session that can create a native sandbox and bind private test sockets. The fixture creates its own projection, synthetic outside files, and Unix and loopback TCP listeners. The streamed probe uses a synthetic loopback Responses fixture and the locked SDK, with no external provider.

The [project task native probes](../../../tests/integration/codex/project-task-native.test.ts) test the separate direct-editing client. The supported runtime uses the digest-pinned Darwin arm64 0.180.0 binary from the locked npm dependency. The runner supplies a private model catalogue that preserves the requested model ID and exposes direct native `apply_patch` for a writer. The exact projection remains read-only except for the approved files. Shell, Code Mode, subagents and plugin tools are disabled. The native CLI advertises a Plan-mode input declaration but refuses calls in the run's Default mode. Role output cannot authorize a check or write outside the projection.

The operator's current private ChatGPT file login supplies only the access and identity token fields to the reserved attempt's private home. The runner rejects missing or unsupported login files and never uses an ambient API key. The temporary file carries no refresh token. Known exit removes the private runtime. On an uncertain exit, the projection and its `-codex` sibling stay available for owner inspection. This path requires the pinned binary and a working macOS sandbox. The synthetic probes exercise native patch containment with no login or paid calls.

```sh
F4_CODEX_HOST_TEST="$locked_codex_binary" npm --prefix ai-runner run test:integration -- --testNamePattern='the locked native sandbox'
```

The probes exercise the named permission profile through the CLI sandbox diagnostic and through an actual SDK tool call. They require positive scoped access and deny reads and writes to synthetic outside files, Git metadata and auth material. They verify that tools cannot reach the synthetic Unix and TCP listeners. The native CLI can add scratch permissions through its platform defaults, so the profile explicitly denies both temporary-directory classes and grants only the exact projection.

The live composition factory requires trusted infrastructure that independently verifies the current projection, policy and containment, claims the durable reservation before supplying narrowly scoped credentials, binds the observed thread, and confirms termination of the owned runtime and its tool descendants. It rejects a missing or mismatched boundary before reading credentials. The native probes establish file, environment and network behavior for their fixture calls. Production needs an independently verified containment provider, durable launch and identity ports, and an authorized authentication source. The offline adapter and its fixture executable cannot supply these live prerequisites.

Live artifact custody records the planned home and private parent identity in the durable launch claim before directory creation. The adapter creates the home exclusively and binds its device and inode before writing SDK files. Partial setup reports a known no-start with any resulting custody record. An unconfirmed bind leaves the pending intent for recovery. A pending path alone does not authorize removal.

Standalone adapter callers can pass persisted custody to `release` after restart. The foreground records the SDK home inventory after confirmed stop and reconciles it with the role outcome in the same private artifact journal as the projected files. Removal requires durable disposition, fresh owned-runtime exit evidence and matching filesystem identities. A known launch refusal can dispose of an unlaunched view while the original model reservation remains held by workflow recovery. A stopped turn can contribute bound token usage even when malformed final output prevents any role result. Omitted and null usage stay unknown through the SDK compatibility envelope.

`status` and the foreground checkpoint show private artifact holds by attempt. When an approved successor plan starts or resumes live under exclusive foreground custody, it also retries retirement for durably settled roles from earlier approvals of the same run. Recovery uses the original reservation, disposition, exit proof and sealed paths. It retires only the scoped artifacts and keeps the original workflow evidence. A changed identity, unverified termination or unobserved result keeps the affected inputs for inspection. The journal stores identity and content digests for retirement and discards the inventory once the scoped retirement is recorded.

For corrective work, the trusted dispatcher supplies `outputMode` with the approved `correctionId`. Mode `correction` applies to a correction worker. Mode `recheck` applies to its independent card reviewer. The launch authority and runtime boundary bind the selection, and the thread receipt carries it. Ordinary implementers and reviewers use their existing schemas without a mode.

Correction workers return per-finding `responses` with `fixed` or `disputed`. Recheck reviewers return per-finding `findings` with `resolved` or `reopened`. Each entry includes an ID and evidence. The adapter attaches the correction ID and actor from the trusted request. It also attaches the recheck tree from the verified projection. The caller must attach the independently observed worker candidate tree and use the exact reserved identities and complete required set when composing the F7a submission.

The launcher replaces an unusable JSONL record with a fixed invalid-event marker before the SDK reads it. Both source bytes and marker expansion count toward the output limit. The parent watchdog schedules the approved execution delay and launcher grace separately, and signals timeout, caller cancellation and transport stops with distinct markers. After launcher-confirmed stop, live runtime exit verification has its own 900 ms window. Missing proof retains uncertainty and artifact custody.

For a programmatic conflict, supply F5b's `conflictRoleOutputSchema` as `CodexLivePorts.conflictOutputSchema` during composition. Set `outputMode` to `{ kind: "conflict", version: 1, previewId }` and `projection.access` to `"read"`. The dispatcher and runtime boundary bind the exact sync assignment, reservation and read-only projection. Keep Git metadata outside that projection. The application can hold a write-capable worktree for later application of approved edits.

A stopped turn can return `{ kind: "proposal" | "question", wire }` as untrusted evidence. Pass `wire` to F5b's decoder with the prepared request and independently observed current conflict. F5c owns applying approved edits and observing Git results.

The `review-and-recheck` mode is for an independently assigned card reviewer on a checked correction. Its final `recheck` result includes the targeted `findings` dispositions and a required `reviewFindings` array with the ordinary review finding shape. For a review without findings, supply an explicit empty array. The adapter binds both arrays to the same reserved reviewer, correction, tree and stopped observation. The `recheck` mode retains its targeted-only result shape.
