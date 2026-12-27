import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  chmod,
  mkdir,
  readFile,
  readdir,
  rename,
  symlink,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { aroundEach, expect, test, vi } from "vitest";
import { evaluateCorrection } from "../../../src/domain/review/contract.js";
import type { ModelAssignment } from "../../../src/domain/coordination/identity.js";
import {
  createOfflineCodexAdapter,
  createLiveCodexAdapter,
  type CodexLivePorts,
  type CodexArtifacts,
  type CodexArtifactIntent,
  type CodexRoleRequest,
  type ThreadBinding,
  type CodexOutputMode,
} from "../../../src/infrastructure/codex/adapter.js";

import {
  conflictResult,
  conflictSchema,
} from "../../fixtures/codex/conflict.js";

import {
  roleDirectory,
  withRoleWorkspace,
} from "../../fixtures/roles/workspace.js";

// Each invocation creates its own spies. Clearing all mocks when a sibling
// starts would erase calls that this test still needs to verify after an await.
vi.setConfig({ clearMocks: false });

aroundEach(withRoleWorkspace);

const tree = "a".repeat(40);
const fixture = fileURLToPath(
  new URL("../../fixtures/codex/protocol.mjs", import.meta.url),
);

async function setup(
  task = "success",
  role: ModelAssignment["role"] = "implementer",
  outputMode?: CodexOutputMode,
) {
  const parent = await roleDirectory("protocol-");
  const executable = join(parent, "protocol");
  // The SDK drives a real subprocess. Both its effort probe and turn use this private fixture.
  await writeFile(
    executable,
    `#!${process.execPath}\n${await readFile(fixture, "utf8")}`,
  );
  await chmod(executable, 0o700);
  const projection = join(parent, "projection");
  await mkdir(projection, { mode: 0o700 });
  await writeFile(join(projection, "scope.txt"), "synthetic view");
  const owner = {
    runId: "run",
    planRef: "approved-plan",
    repository: join(parent, "source"),
  };
  const input = role === "correction" ? "b".repeat(40) : tree;
  const attempt = outputMode ? `attempt-${outputMode.kind}` : "attempt";
  const assignment: ModelAssignment = {
    ...owner,
    id: "assignment",
    attemptId: attempt,
    generation: 1,
    role,
    actor: outputMode ? `actor-${outputMode.kind}` : "actor",
    scope:
      role === "conflict-resolution"
        ? { kind: "sync", previewId: "preview" }
        : { kind: "card", cardId: "F4" },
    sessionId: outputMode ? `session-${outputMode.kind}` : "runner-session",
    profileId: "profile",
    input,
    requested: {
      provider: "openai",
      client: "codex",
      model: "fixture-model",
      effort: "high",
    },
    worktree: {
      ...owner,
      id: "view",
      claimId: "claim",
      attemptId: attempt,
      generation: 1,
      path: join(parent, "worktree"),
      ref: "refs/heads/fixture",
      head: input,
      access: role === "reviewer" ? "read" : "write",
    },
    files: role === "reviewer" ? [] : ["scope.txt"],
    reviewId: role === "reviewer" ? "review" : null,
    ...(role === "reviewer"
      ? {
          reviewSubject: {
            worker: "worker",
            ref: "refs/heads/fixture",
            claimId: "claim",
            generation: 1,
            workerAttemptId: "worker-attempt",
            head: tree,
          },
        }
      : {}),
    toolPolicy: "restricted-v1",
  };
  const request: CodexRoleRequest = {
    reservationId: "reservation",
    assignment,
    projection: {
      directory: projection,
      object: input,
      ...(outputMode?.kind === "conflict" ? { access: "read" as const } : {}),
    },
    ...(outputMode ? { outputMode } : {}),
    profile: {
      id: "profile",
      timeoutMs: 1800,
      maxPromptBytes: 4096,
      maxOutputBytes: 8192,
    },
    rules: "Use the fixture scope.",
    task,
  };
  const bindings = new Map<string, ThreadBinding>();
  const bindThread = vi.fn(async (binding: ThreadBinding) => {
    if (bindings.has(binding.threadId)) return false;
    bindings.set(binding.threadId, binding);
    return true;
  });
  const adapter = createOfflineCodexAdapter({
    executable,
    temporaryDirectory: parent,
    launcher: fileURLToPath(
      new URL("../../../src/infrastructure/codex/launcher.ts", import.meta.url),
    ),
    bindThread,
    conflictOutputSchema: conflictSchema,
  });
  return { request, adapter, bindThread, bindings, parent, executable };
}

test("binds the reserved attempt and reported usage independently of model text", async () => {
  // given: an isolated fixture and synthetic ambient values
  const { request, parent, executable } = await setup();
  // when: an isolated process starts one streamed turn under those overrides
  const { stdout } = await promisify(execFile)(
    globalThis.process.execPath,
    [
      "--import",
      new URL("../sqlite/resolve-typescript.mjs", import.meta.url).href,
      fileURLToPath(new URL("./ambient-process.ts", import.meta.url)),
      JSON.stringify({ request, parent, executable }),
    ],
    {
      timeout: 4_000,
      env: {
        HOME: parent,
        TMPDIR: parent,
        PATH: globalThis.process.env.PATH,
        OPENAI_API_KEY: "synthetic-parent-value",
        OFFLINE_TEST_PARENT_SECRET: "synthetic-parent-value",
        __CF_USER_TEXT_ENCODING: "synthetic-parent-value",
      },
    },
  );
  const { observed, bindings, process, mode, released } = JSON.parse(stdout);

  // then: result and usage are separate from claimed settings
  expect(observed).toMatchObject({
    kind: "completed",
    output: { kind: "completed" },
    exit: "stopped",
    threadId: "fixture-thread",
    threadIdentityVerified: true,
    progressEvents: 1,
    observed: { model: null, effort: null },
    usage: {
      inputTokens: 248,
      cachedInputTokens: 37,
      cacheWriteInputTokens: 5,
      outputTokens: 60,
      reasoningOutputTokens: 21,
    },
  });
  expect(bindings).toEqual([
    {
      runId: "run",
      planRef: "approved-plan",
      reservationId: "reservation",
      assignmentId: "assignment",
      attemptId: "attempt",
      sessionId: "runner-session",
      role: "implementer",
      threadId: "fixture-thread",
    },
  ]);
  expect(Date.parse(observed.endedAt)).toBeGreaterThanOrEqual(
    Date.parse(observed.startedAt!),
  );
  const home = observed.artifacts!.directory;
  const allowedEnvironment = [
    "CODEX_API_KEY",
    "CODEX_HOME",
    "CODEX_INTERNAL_ORIGINATOR_OVERRIDE",
    "HOME",
    "PATH",
    "PWD",
    "TMPDIR",
  ];
  if (globalThis.process.platform === "darwin") {
    allowedEnvironment.push("__CF_USER_TEXT_ENCODING");
    expect(process.env.__CF_USER_TEXT_ENCODING).toMatch(
      /^0x[0-9A-Fa-f]+:0x[0-9A-Fa-f]+:0x[0-9A-Fa-f]+$/,
    );
  }
  expect(Object.keys(process.env).sort()).toEqual(allowedEnvironment.sort());
  expect(process.env).toMatchObject({
    HOME: home,
    CODEX_HOME: join(home, "codex"),
    CODEX_API_KEY: "synthetic-offline-sdk-key",
  });
  expect(process.argv).toEqual(
    expect.arrayContaining([
      "--model",
      "fixture-model",
      "--effort",
      "high",
      "--ephemeral",
      "--ignore-rules",
      "--no-subagents",
      'openai_base_url="http://127.0.0.1:0"',
      'approval_policy="never"',
      'web_search="disabled"',
    ]),
  );
  expect(process.argv).not.toContain("resume");
  expect(process.argv).not.toContain("--sandbox");
  expect(process.prompt).toContain(request.rules);
  expect(process.schema).toMatchObject({
    type: "object",
    required: ["result"],
  });
  expect(mode).toBe(0o700);
  expect(released).toBe(true);
  await expect(stat(home)).rejects.toMatchObject({ code: "ENOENT" });
});

test.each([
  ["blocker", "blocker", "implementer"],
  ["review", "completed", "reviewer"],
  ["failed", "failed", "implementer"],
  ["failed-nonzero", "failed", "implementer"],
  ["no-terminal", "unknown", "implementer"],
  ["missing-thread", "unknown", "implementer"],
  ["duplicate-thread", "unknown", "implementer"],
  ["changed-thread", "unknown", "implementer"],
  ["double-terminal", "unknown", "implementer"],
  ["malformed-final", "unknown", "implementer"],
  ["partial-only", "unknown", "implementer"],
  ["commentary-phase", "completed", "implementer"],
  ["native-command-item", "completed", "implementer"],
  ["startup-diagnostic", "completed", "implementer"],
  ["wrong-role", "unknown", "implementer"],
  ["invalid-usage", "unknown", "implementer"],
  ["numeric-usage", "unknown", "implementer"],
  ["boolean-usage", "unknown", "implementer"],
  ["string-usage", "unknown", "implementer"],
  ["missing-usage", "completed", "implementer"],
  ["omitted-usage", "completed", "implementer"],
  ["null-usage", "completed", "implementer"],
  ["stream-error", "disconnected", "implementer"],
  ["uncertain-write", "disconnected", "implementer"],
  ["post-terminal-exit", "disconnected", "implementer"],
  ["oversized", "output-limit", "implementer"],
  ["oversized-stderr", "output-limit", "implementer"],
] as const)("classifies %s as %s", async (task, expected, role) => {
  // given: the subprocess emits the named protocol sequence
  const { request, adapter } = await setup(task, role);
  // when: the adapter consumes one turn
  const result = await adapter.start(request);
  // then: raw errors and mismatched final data do not become evidence
  expect(result.kind).toBe(expected);
  if (
    [
      "invalid-usage",
      "numeric-usage",
      "boolean-usage",
      "string-usage",
    ].includes(task)
  )
    expect(result).toMatchObject({
      kind: "unknown",
      reason: "invalid-usage",
      exit: "stopped",
    });
  if (task === "uncertain-write")
    expect(result).toMatchObject({ kind: "disconnected", reason: "transport" });
  expect(JSON.stringify(result)).not.toContain("synthetic private raw error");
  if (expected !== "completed" && expected !== "blocker") {
    if (
      task === "malformed-final" ||
      task === "partial-only" ||
      task === "wrong-role"
    ) {
      expect(result.usage).toMatchObject({
        inputTokens: 248,
        outputTokens: 60,
      });
    } else expect(result.usage).toBeNull();
    expect("output" in result).toBe(false);
  }
  if (["omitted-usage", "null-usage", "missing-usage", "failed"].includes(task))
    expect(result.usage).toBeNull();
  if (expected === "disconnected") {
    expect(await adapter.release(result.artifacts!, "durably-recorded")).toBe(
      false,
    );
    expect(await adapter.release(result.artifacts!, "reconciled")).toBe(true);
  }
});

test.each([
  "malformed-line",
  "null-frame",
  "scalar-frame",
  "number-frame",
  "boolean-frame",
  "array-frame",
  "missing-type-frame",
  "numeric-type-frame",
])(
  "keeps a stopped turn with %s separate from a transport disconnect",
  async (task) => {
    // given: a valid thread and turn surrounded by an unusable protocol record
    const { adapter, request } = await setup(task);
    // when: the locked SDK consumes the protocol and the child exits
    const result = await adapter.start(request);
    // then: a malformed record carries neither raw data nor completion authority
    expect(result).toMatchObject({
      kind: "unknown",
      reason: "invalid-event",
      exit: "stopped",
      usage: null,
    });
    expect(result).not.toHaveProperty("output");
    expect(JSON.stringify(result)).not.toContain("synthetic private raw error");
  },
);

test("bounds the SDK stream even when malformed records expand to a safe marker", async () => {
  // given: raw malformed records fit within the approved byte budget
  const { adapter, request } = await setup("malformed-flood");
  // when: the launcher normalizes the records
  const result = await adapter.start(request);
  // then: expanded records cannot exceed the same budget
  expect(result).toMatchObject({
    kind: "output-limit",
    reason: "output-limit",
    exit: "stopped",
  });
});

test("allows a healthy turn with a long valid timeout and rejects an unrepresentable delay", async () => {
  // given: a turn that finishes quickly and two approved timeout candidates
  const { request, adapter, bindThread } = await setup();
  // when: the unrepresentable delay is offered before the true long timeout
  const invalid = await adapter.start({
    ...request,
    profile: { ...request.profile, timeoutMs: 2 ** 31 },
  });
  const healthy = await adapter.start({
    ...request,
    profile: { ...request.profile, timeoutMs: 2_147_483_000 },
  });
  // then: the invalid input starts no process and the healthy turn can complete
  expect(invalid).toMatchObject({
    kind: "not-started",
    reason: "invalid-request",
  });
  expect(healthy).toMatchObject({ kind: "completed", exit: "stopped" });
  expect(bindThread).toHaveBeenCalledTimes(1);
});

test("rejects a thread attached to a different attempt and reserves each start once", async () => {
  // given: the transport repeats a thread ID on a different reservation
  const { request, adapter, bindThread } = await setup();
  const first = await adapter.start(request);
  const replay = await adapter.start(request);
  const next = await adapter.start({
    ...request,
    reservationId: "next",
    assignment: {
      ...request.assignment,
      id: "second",
      attemptId: "second",
      worktree: { ...request.assignment.worktree, attemptId: "second" },
    },
  });
  // then: neither delivery can yield a second confirmed role result
  expect(first.kind).toBe("completed");
  expect(replay).toMatchObject({
    kind: "not-started",
    reason: "reservation-used",
  });
  expect(next).toMatchObject({ kind: "unknown", reason: "thread-binding" });
  expect(bindThread).toHaveBeenCalledTimes(2);
});

test("times out without releasing the interrupted write or its private recovery material", async () => {
  // given: a synthetic turn writes and ignores graceful termination
  const { request, adapter } = await setup("timeout");
  // when: its deadline expires
  const result = await adapter.start({
    ...request,
    profile: { ...request.profile, timeoutMs: 1300 },
  });
  // then: the owned process is stopped and reconciliation still governs cleanup
  expect(result).toMatchObject({
    kind: "timeout",
    reason: "timeout",
    exit: "stopped",
    threadIdentityVerified: true,
  });
  expect(
    await readFile(join(request.projection.directory, "scope.txt"), "utf8"),
  ).toBe("interrupted synthetic edit");
  expect(await adapter.release(result.artifacts!, "durably-recorded")).toBe(
    false,
  );
  expect(await adapter.release(result.artifacts!, "reconciled")).toBe(true);
});

test("stops a running turn as a timeout when the parent watchdog expires first", async () => {
  // given: the native deadline is later than the parent watchdog
  const { request, executable, parent, bindThread } = await setup("timeout");
  const adapter = createOfflineCodexAdapter({
    executable,
    temporaryDirectory: parent,
    bindThread,
    launcher: fileURLToPath(
      new URL("../../fixtures/codex/watchdog.mjs", import.meta.url),
    ),
  });
  // when: the parent times out while the synthetic turn is still running
  const result = await adapter.start({
    ...request,
    profile: { ...request.profile, timeoutMs: 1200 },
  });
  // then: stopping the owned child preserves the timeout cause
  expect(result).toMatchObject({
    kind: "timeout",
    reason: "timeout",
    exit: "stopped",
  });
  expect(bindThread).toHaveBeenCalledTimes(1);
  expect(await adapter.release(result.artifacts!, "reconciled")).toBe(true);
});

test("cancels a running turn and retains uncertainty after termination", async () => {
  // given: a running fixture with a cancellable reservation
  const { request, adapter, bindThread } = await setup("cancel");
  const controller = new AbortController();
  const running = adapter.start(request, controller.signal);
  try {
    await vi.waitFor(() => expect(bindThread).toHaveBeenCalledTimes(1));
  } finally {
    // when: the caller cancels, including if the binding check failed
    controller.abort();
    await running;
  }
  // then: cancellation carries no completion authority
  const result = await running;
  expect(result).toMatchObject({ kind: "cancelled", exit: "stopped" });
  expect(await adapter.release(result.artifacts!, "durably-recorded")).toBe(
    false,
  );
});

test.each([
  ["timeout", "timeout"],
  ["cancel", "cancelled"],
  ["oversized", "output-limit"],
] as const)(
  "preserves the %s cause and rejects an ambiguous thread",
  async (scenario, reason) => {
    // given: conflicting SDK thread announcements before the synthetic turn stops
    const { request, adapter, bindThread } = await setup(
      `conflicting-${scenario}`,
    );
    const controller = new AbortController();
    const running = adapter.start(request, controller.signal);

    // when: the launcher stops the turn, or the caller cancels a running turn
    if (scenario === "cancel") {
      try {
        await vi.waitFor(async () => {
          expect(
            await readFile(
              join(request.projection.directory, "scope.txt"),
              "utf8",
            ),
          ).toBe("interrupted synthetic edit");
        });
      } finally {
        controller.abort();
        await running;
      }
    }
    const observation = await running;

    // then: the process cause and loss of thread authority are both observable
    expect(bindThread).toHaveBeenCalledTimes(1);
    expect(observation).toMatchObject({
      kind: reason,
      reason,
      exit: "stopped",
      threadId: "fixture-thread",
      threadIdentityVerified: false,
      usage: null,
    });
  },
);

test.each([
  ["buffered-limit", "output-limit"],
  ["split-limit", "output-limit"],
  ["bare-cr", "malformed"],
  ["partial-timeout", "timeout"],
  ["partial-eof", "invalid-event"],
  ["malformed-line", "invalid-event"],
  ["oversized-stderr", "output-limit"],
] as const)(
  "withholds thread verification for incomplete %s evidence",
  async (scenario, reason) => {
    // given: a first thread binds before the launcher or SDK loses output
    const { request, adapter, bindThread } = await setup(scenario);

    // when: the locked SDK consumes the real launcher stream
    const observation = await adapter.start(request);

    // then: a stopped process keeps its diagnostic and carries no price authority
    expect(bindThread).toHaveBeenCalledTimes(1);
    expect(observation).toMatchObject({
      reason,
      exit: "stopped",
      threadId: "fixture-thread",
      threadIdentityVerified: false,
      usage: null,
    });
  },
);

test.each([
  ["literal-replacement-failed", "failed", true],
  ["escaped-replacement-failed", "failed", true],
  ["split-replacement-failed", "failed", true],
  ["literal-replacement-completed", "completed", true],
  ["failed-no-lf", "failed", true],
  ["completed-no-lf", "completed", true],
  ["split-invalid-utf8", "failed", false],
  ["partial-utf8-eof", "unknown", false],
] as const)(
  "verifies complete UTF-8 and JSONL for %s",
  async (scenario, kind, verified) => {
    // given: a synthetic turn with controlled native stdout bytes and frame boundaries
    const { request, adapter, bindThread } = await setup(scenario);

    // when: the launcher forwards stdout to the SDK through EOF
    const observation = await adapter.start(request);

    // then: diagnostics and measurements remain independent of encoding validity
    expect(bindThread).toHaveBeenCalledOnce();
    expect(observation).toMatchObject({
      kind,
      exit: "stopped",
      threadId: "fixture-thread",
      threadIdentityVerified: verified,
      usage:
        kind === "completed" ? { inputTokens: 248, outputTokens: 60 } : null,
    });
    if (kind === "completed")
      expect(observation.modelDurationMs).toEqual(expect.any(Number));
    if (scenario === "partial-utf8-eof")
      expect(observation).toMatchObject({ reason: "invalid-event" });
    if (scenario === "split-invalid-utf8" || scenario === "partial-utf8-eof") {
      const launcherExit = await readFile(
        join(observation.artifacts!.directory, "exit.json"),
        "utf8",
      );
      expect(JSON.parse(launcherExit)).toMatchObject({ stdoutFrames: null });
    }
  },
);

test("blocks unsupported live starts before reading credentials or allocating a session", async () => {
  // given: a structurally valid project and no released production boundary
  const { request } = await setup();
  // when: the live guard sees the eligible request
  const result = await createLiveCodexAdapter().start(request);
  // then: no attempt has started
  expect(result).toMatchObject({
    kind: "not-started",
    reason: "isolation-unverified",
    startedAt: null,
    artifacts: null,
  });
});

test("rejects wrong profiles, candidates, and bounded contexts before launch", async () => {
  // given: different invalid variants of an approved request
  const { request, adapter, bindThread } = await setup();
  // when: each is offered to the adapter
  for (const invalid of [
    { ...request, profile: { ...request.profile, id: "different" } },
    {
      ...request,
      projection: { ...request.projection, object: "b".repeat(40) },
    },
    { ...request, rules: "x".repeat(5000) },
    {
      ...request,
      assignment: {
        ...request.assignment,
        requested: { ...request.assignment.requested, effort: "unsupported" },
      },
    },
  ]) {
    expect(await adapter.start(invalid)).toMatchObject({
      kind: "not-started",
      reason: "invalid-request",
    });
  }
  // then: nothing bound an attempt to a thread
  expect(bindThread).not.toHaveBeenCalled();
});

test("does not turn a missing counter into SDK-normalized zero", async () => {
  // given: the raw native protocol omits cache-write usage
  const { request, adapter } = await setup("partial-usage");
  // when: the SDK consumes its normal turn
  const result = await adapter.start(request);
  // then: the independent observation preserves the reported counters
  expect(result).toMatchObject({
    kind: "completed",
    usage: { inputTokens: 248, cacheWriteInputTokens: null },
  });
});

async function liveFixture(
  task?: string,
  role?: ModelAssignment["role"],
  outputMode?: CodexOutputMode,
) {
  const { request, bindThread, parent, executable } = await setup(
    task,
    role,
    outputMode,
  );
  const calls: string[] = [];
  let intent: CodexArtifactIntent | null = null;
  let stored: CodexArtifacts | null = null;
  let status: "stopped" | "not-started" | null = null;
  let disposition: "durably-recorded" | "reconciled" | null = null;
  const boundary = {
    assignment: request.assignment,
    profile: request.profile,
    reservationId: request.reservationId,
    executable,
    temporaryDirectory: parent,
    projection: request.projection,
    ...(outputMode ? { outputMode } : {}),
    version: "0.180.0",
    confirmExit: vi.fn(async () => {
      calls.push("exit");
      return status === "stopped";
    }),
  } as const;
  const ports: CodexLivePorts = {
    conflictOutputSchema: conflictSchema,
    verifyBoundary: async () => boundary,
    claimReservedLaunch: vi.fn(async (_command, home) => {
      calls.push("claim");
      intent = structuredClone(home);
      await expect(stat(home.directory)).rejects.toMatchObject({
        code: "ENOENT",
      });
      return true;
    }),
    recordArtifactIdentity: vi.fn(async (home) => {
      calls.push("custody");
      expect(home.directory).toBe(intent?.directory);
      expect(home.identity).toBeTruthy();
      stored = structuredClone(home);
      return true;
    }),
    readArtifactDisposition: async () =>
      stored && disposition ? { artifacts: stored, disposition } : null,
    observeArtifactExit: async () =>
      stored && status ? { artifacts: stored, exit: status } : null,
    readScopedCredential: vi.fn(async () => {
      calls.push("credential");
      return "synthetic-live-test";
    }),
    bindThread,
    launcher: fileURLToPath(
      new URL("../../../src/infrastructure/codex/launcher.ts", import.meta.url),
    ),
  };
  return {
    request,
    ports,
    calls,
    boundary,
    bindThread,
    parent,
    stored: () => stored,
    evidence: (
      newStatus: typeof status,
      newDisposition: typeof disposition,
    ) => {
      status = newStatus;
      disposition = newDisposition;
    },
  };
}

test("live composition requires the exact boundary and durable launch claim before reading credentials", async () => {
  // given: another reservation or a lost durable launch claim
  const { request, ports, boundary, bindThread } = await liveFixture();
  const claimReservedLaunch = vi.fn(async () => false);
  // when: both are offered to the live factory
  const mismatch = await createLiveCodexAdapter({
    ...ports,
    verifyBoundary: async () => ({
      ...boundary,
      reservationId: "someone-elses-reservation",
    }),
    claimReservedLaunch,
  }).start(request);
  const alreadyClaimed = await createLiveCodexAdapter({
    ...ports,
    claimReservedLaunch,
  }).start(request);
  // then: neither branch obtains credentials or starts a process
  expect(mismatch).toMatchObject({
    kind: "not-started",
    reason: "isolation-unverified",
  });
  expect(alreadyClaimed).toMatchObject({
    kind: "not-started",
    reason: "reservation-used",
  });
  expect(claimReservedLaunch).toHaveBeenCalledTimes(1);
  expect(ports.readScopedCredential).not.toHaveBeenCalled();
  expect(bindThread).not.toHaveBeenCalled();
});

test("records exact custody before setup and returns a recoverable no-start on partial setup failure", async () => {
  // given: the private home has been claimed and a setup file collides
  const { request, ports, calls, bindThread, evidence } = await liveFixture();
  const adapter = createLiveCodexAdapter({
    ...ports,
    recordArtifactIdentity: async (home) => {
      const bound = await ports.recordArtifactIdentity(home);
      await writeFile(
        join(home.directory, "codex"),
        "synthetic setup collision",
      );
      return bound;
    },
  });
  // when: role preparation fails
  const result = await adapter.start(request);
  // then: the owner can reconcile the exact partial home and no SDK was launched
  expect(result).toMatchObject({
    kind: "not-started",
    reason: "runtime-setup-failed",
    exit: "not-started",
    startedAt: null,
  });
  expect(calls).toEqual(["claim", "credential", "custody"]);
  expect(bindThread).not.toHaveBeenCalled();
  const home = structuredClone(result.artifacts!);
  expect(await readFile(join(home.directory, "codex"), "utf8")).toBe(
    "synthetic setup collision",
  );
  expect(
    await createLiveCodexAdapter(ports).release(home, "durably-recorded"),
  ).toBe(false);
  evidence("not-started", "durably-recorded");
  expect(
    await createLiveCodexAdapter(ports).release(home, "durably-recorded"),
  ).toBe(true);
});

test("exclusive home creation preserves an existing entry at the claimed path", async () => {
  // given: an unexpected entry appears after the pending intent commits
  const { request, ports, bindThread } = await liveFixture();
  const adapter = createLiveCodexAdapter({
    ...ports,
    claimReservedLaunch: async (command, intent) => {
      const claimed = await ports.claimReservedLaunch(command, intent);
      await mkdir(intent.directory, { mode: 0o700 });
      await writeFile(join(intent.directory, "keep"), "unexpected owner");
      return claimed;
    },
  });
  // when: mkdir rejects the existing path
  const result = await adapter.start(request);
  // then: it never becomes owned artifact custody and nothing deletes it
  expect(result).toMatchObject({
    kind: "not-started",
    reason: "runtime-setup-failed",
    artifacts: { identity: null },
  });
  expect(ports.recordArtifactIdentity).not.toHaveBeenCalled();
  expect(bindThread).not.toHaveBeenCalled();
  expect(await adapter.release(result.artifacts!, "reconciled")).toBe(false);
  expect(
    await readFile(join(result.artifacts!.directory, "keep"), "utf8"),
  ).toBe("unexpected owner");
});

test("setup rejects replacement of the artifact directory during the custody bind", async () => {
  // given: a synthetic directory is replaced while confirmation is outstanding
  const { request, ports, bindThread, parent } = await liveFixture();
  const foreign = join(parent, "foreign-sentinel");
  await mkdir(foreign, { mode: 0o700 });
  const adapter = createLiveCodexAdapter({
    ...ports,
    recordArtifactIdentity: async (home) => {
      const bound = await ports.recordArtifactIdentity(home);
      await rename(home.directory, join(parent, "moved-before-setup"));
      await symlink(foreign, home.directory);
      return bound;
    },
  });
  // when: setup rechecks the verified home identity
  const result = await adapter.start(request);
  // then: it neither prepares files in the replacement nor launches the SDK
  expect(result).toMatchObject({
    kind: "not-started",
    reason: "custody-unverified",
    exit: "not-started",
  });
  await expect(stat(join(foreign, "codex"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(bindThread).not.toHaveBeenCalled();
});

test("a failed identity bind preserves the pending home without launching or deleting it", async () => {
  // given: the durable creation intent is recorded but the exact inode bind fails
  const { request, ports, bindThread } = await liveFixture();
  const adapter = createLiveCodexAdapter({
    ...ports,
    recordArtifactIdentity: async () => {
      throw new Error("synthetic store loss");
    },
  });
  // when: the adapter cannot confirm the exact artifact identity
  const result = await adapter.start(request);
  // then: the home is disclosed and retained under the pending intent
  expect(result).toMatchObject({
    kind: "not-started",
    reason: "custody-unverified",
    exit: "not-started",
    startedAt: null,
  });
  expect(bindThread).not.toHaveBeenCalled();
  expect((await stat(result.artifacts!.directory)).isDirectory()).toBe(true);
  expect(await adapter.release(result.artifacts!, "reconciled")).toBe(false);
});

test.each([true, false])(
  "live completion and reconstructed custody require owned exit %s",
  async (exitConfirmed) => {
    // given: durable fixture ports and a synthetic CLI
    const { request, ports, calls, stored, evidence } = await liveFixture();
    if (exitConfirmed) evidence("stopped", "durably-recorded");
    const adapter = createLiveCodexAdapter(ports);
    // when: the started SDK reports a completed turn
    const observed = await adapter.start(request);
    // then: a missing independent exit strips completion, and delayed proof permits cleanup after reconstruction
    expect(calls).toEqual(["claim", "credential", "custody", "exit"]);
    expect(observed).toMatchObject(
      exitConfirmed
        ? { kind: "completed", exit: "stopped" }
        : {
            kind: "unknown",
            reason: "termination-unverified",
            exit: "unknown",
            usage: null,
          },
    );
    const reconstructed = createLiveCodexAdapter(ports);
    const artifacts = JSON.parse(JSON.stringify(stored())) as CodexArtifacts;
    expect(artifacts).toEqual(observed.artifacts);
    if (!exitConfirmed) {
      evidence(null, "reconciled");
      expect(await reconstructed.release(artifacts, "reconciled")).toBe(false);
      evidence("stopped", null);
      expect(await reconstructed.release(artifacts, "reconciled")).toBe(false);
      evidence("stopped", "reconciled");
      expect(await reconstructed.release(artifacts, "durably-recorded")).toBe(
        false,
      );
    }
    expect(
      await reconstructed.release(
        artifacts,
        exitConfirmed ? "durably-recorded" : "reconciled",
      ),
    ).toBe(true);
    await expect(stat(artifacts.directory)).rejects.toMatchObject({
      code: "ENOENT",
    });
  },
);

test.each([
  ["watchdog", "affirmative", "timeout"],
  ["watchdog", "negative", "unknown"],
  ["watchdog", "pending", "unknown"],
  ["caller", "affirmative", "cancelled"],
] as const)(
  "verifies owned exit separately after a %s stop with %s observation",
  async (stop, proof, expected) => {
    // given: the real launcher deadline is later than the adapter watchdog
    const {
      request: approved,
      ports,
      boundary,
      bindThread,
      stored,
      evidence,
    } = await liveFixture("timeout");
    const request = {
      ...approved,
      profile: { ...approved.profile, timeoutMs: 1200 },
    };
    const confirmExit = vi.fn(async () => {
      // Wait for an asynchronous observation after the launcher reports its exit.
      const native = JSON.parse(
        await readFile(join(stored()!.directory, "exit.json"), "utf8"),
      );
      if (native.exit !== "stopped") return false;
      if (proof === "pending") return new Promise<boolean>(() => {});
      return proof === "affirmative";
    });
    const adapter = createLiveCodexAdapter({
      ...ports,
      launcher: fileURLToPath(
        new URL("../../fixtures/codex/watchdog.mjs", import.meta.url),
      ),
      verifyBoundary: async () => ({
        ...boundary,
        profile: request.profile,
        confirmExit,
      }),
    });
    const controller = new AbortController();
    // when: the caller cancels an observed start or the execution watchdog expires
    const running = adapter.start(request, controller.signal);
    if (stop === "caller") {
      try {
        await vi.waitFor(() => expect(bindThread).toHaveBeenCalledOnce());
      } finally {
        controller.abort();
        await running;
      }
    }
    const result = await running;
    // then: a bounded independent observation controls whether termination is confirmed
    expect(confirmExit).toHaveBeenCalledOnce();
    expect(bindThread).toHaveBeenCalledOnce();
    expect(
      JSON.parse(
        await readFile(join(result.artifacts!.directory, "exit.json"), "utf8"),
      ),
    ).toMatchObject({
      cause: stop === "watchdog" ? "timeout" : "cancelled",
      exit: "stopped",
    });
    expect(result).toMatchObject({
      kind: expected,
      reason: proof === "affirmative" ? expected : "termination-unverified",
      exit: proof === "affirmative" ? "stopped" : "unknown",
      usage: null,
    });
    expect(result).not.toHaveProperty("output");

    const recovered = createLiveCodexAdapter(ports);
    expect(await recovered.release(result.artifacts!, "reconciled")).toBe(
      false,
    );
    evidence(proof === "affirmative" ? "stopped" : null, "reconciled");
    expect(await recovered.release(result.artifacts!, "reconciled")).toBe(
      proof === "affirmative",
    );
    if (proof === "affirmative") {
      await expect(stat(result.artifacts!.directory)).rejects.toMatchObject({
        code: "ENOENT",
      });
    } else {
      expect((await stat(result.artifacts!.directory)).isDirectory()).toBe(
        true,
      );
    }
  },
  6000,
);

test("recovery preserves foreign, mismatched and replaced artifact custody", async () => {
  // given: a completed fixture and independent durable proofs for its original home
  const { request, ports, evidence, parent } = await liveFixture();
  evidence("stopped", "durably-recorded");
  const result = await createLiveCodexAdapter(ports).start(request);
  const home = result.artifacts!;
  const foreign = join(parent, "foreign-sentinel");
  await mkdir(foreign, { mode: 0o700 });
  await writeFile(join(foreign, "keep"), "foreign");
  const recovered = createLiveCodexAdapter(ports);
  // when: a different attempt, different exit receipt or replaced path is offered
  expect(
    await recovered.release(
      { ...home, attemptId: "foreign" },
      "durably-recorded",
    ),
  ).toBe(false);
  expect(
    await createLiveCodexAdapter({
      ...ports,
      observeArtifactExit: async () => ({
        artifacts: { ...home, reservationId: "other" },
        exit: "stopped",
      }),
    }).release(home, "durably-recorded"),
  ).toBe(false);
  await rename(home.directory, join(parent, "moved-home"));
  await symlink(foreign, home.directory);
  expect(await recovered.release(home, "durably-recorded")).toBe(false);
  await rm(home.directory);
  await mkdir(home.directory, { mode: 0o700 });
  await writeFile(join(home.directory, "keep"), "replacement");
  expect(await recovered.release(home, "durably-recorded")).toBe(false);
  // then: unrelated and replacement data survive
  expect(await readFile(join(foreign, "keep"), "utf8")).toBe("foreign");
  expect(await readFile(join(home.directory, "keep"), "utf8")).toBe(
    "replacement",
  );
});

const correctionMode = {
  kind: "correction",
  correctionId: "approved-correction",
} as const;
const recheckMode = {
  kind: "recheck",
  correctionId: "approved-correction",
} as const;

test.each([
  ["fixed", "resolved", "passed"],
  ["fixed", "reopened", "blocked"],
  ["disputed", "resolved", "paused"],
] as const)(
  "independently binds %s and %s evidence that F7a evaluates as %s",
  async (workerDecision, reviewDecision, expected) => {
    // given: two independently scoped live reservations and one bound thread ledger
    const worker = await liveFixture(
      `correction-${workerDecision}`,
      "correction",
      correctionMode,
    );
    const reviewer = await liveFixture(
      `recheck-${reviewDecision}`,
      "reviewer",
      recheckMode,
    );
    worker.evidence("stopped", "durably-recorded");
    reviewer.evidence("stopped", "durably-recorded");
    const threadIds = new Set<string>();
    const bindThread = vi.fn(async ({ threadId }: ThreadBinding) => {
      if (threadIds.has(threadId)) return false;
      threadIds.add(threadId);
      return true;
    });
    // when: both turns run through the locked SDK using the synthetic executable
    const correction = await createLiveCodexAdapter({
      ...worker.ports,
      bindThread,
    }).start(worker.request);
    const recheck = await createLiveCodexAdapter({
      ...reviewer.ports,
      bindThread,
    }).start(reviewer.request);
    // then: F7a receives distinct thread-bound evidence with identities supplied by the adapter
    expect(bindThread.mock.calls.map(([binding]) => binding)).toEqual([
      expect.objectContaining({
        attemptId: "attempt-correction",
        role: "correction",
        outputMode: correctionMode,
        threadId: `fixture-thread-correction-${workerDecision}`,
      }),
      expect.objectContaining({
        attemptId: "attempt-recheck",
        role: "reviewer",
        outputMode: recheckMode,
        threadId: `fixture-thread-recheck-${reviewDecision}`,
      }),
    ]);
    if (
      correction.kind !== "completed" ||
      correction.output.kind !== "correction" ||
      recheck.kind !== "completed" ||
      recheck.output.kind !== "recheck"
    )
      throw new Error("Missing bound correction or recheck");
    const { correctionId, worker: actor, responses } = correction.output;
    const {
      reviewer: reviewerIdentity,
      tree: newTree,
      findings,
    } = recheck.output;
    expect(recheck.output.correctionId).toBe(correctionId);
    const command = {
      correctionId,
      worker: actor,
      tree: newTree,
      responses,
      recheck: { reviewer: reviewerIdentity, tree: newTree, findings },
    };
    expect(
      evaluateCorrection(command, {
        correctionAssignment: () => ({
          worker: "actor-correction",
          reviewer: "actor-recheck",
          originalTree: worker.request.assignment.input,
          newTree: reviewer.request.assignment.input,
          requiredIds: ["required-finding"],
        }),
        correctionSubmissionBound: (id, value) =>
          id === correctionMode.correctionId && value === command,
        correctionRecorded: () => false,
        requirementChanged: () => false,
        reviewSubmissionBound: () => false,
        reviewAssignment: () => null,
        reviewRecorded: () => false,
      }),
    ).toEqual({ version: 1, kind: expected });
    expect(
      evaluateCorrection(
        { ...command, responses: [] },
        {
          correctionAssignment: () => ({
            worker: actor,
            reviewer: reviewerIdentity,
            originalTree: worker.request.assignment.input,
            newTree,
            requiredIds: ["required-finding"],
          }),
          correctionSubmissionBound: () => true,
          correctionRecorded: () => false,
          requirementChanged: () => false,
          reviewSubmissionBound: () => false,
          reviewAssignment: () => null,
          reviewRecorded: () => false,
        },
      ).kind,
    ).toBe("paused");
  },
);

test.each([
  ["success", "correction", correctionMode],
  ["correction-forged", "correction", correctionMode],
  ["review", "reviewer", recheckMode],
  ["recheck-resolved", "reviewer", undefined],
  ["correction-fixed", "implementer", undefined],
] as const)(
  "rejects %s output outside its trusted role mode",
  async (task, role, mode) => {
    const { request, adapter } = await setup(task, role, mode);
    expect(await adapter.start(request)).toMatchObject({
      kind: "unknown",
      reason: "invalid-output",
      exit: "stopped",
    });
  },
);

test("rejects a missing, wrong-role or mismatched boundary output mode before launch", async () => {
  const missing = await setup("correction-fixed", "correction");
  expect(await missing.adapter.start(missing.request)).toMatchObject({
    kind: "not-started",
    reason: "invalid-request",
  });
  const wrong = await setup("recheck-resolved", "implementer", recheckMode);
  expect(await wrong.adapter.start(wrong.request)).toMatchObject({
    kind: "not-started",
    reason: "invalid-request",
  });
  const live = await liveFixture("recheck-resolved", "reviewer", recheckMode);
  const mismatch = await createLiveCodexAdapter({
    ...live.ports,
    verifyBoundary: async () => ({
      ...live.boundary,
      outputMode: { ...recheckMode, correctionId: "another-correction" },
    }),
  }).start(live.request);
  expect(mismatch).toMatchObject({
    kind: "not-started",
    reason: "isolation-unverified",
  });
  expect(live.ports.claimReservedLaunch).not.toHaveBeenCalled();
  expect(wrong.bindThread).not.toHaveBeenCalled();
  expect(missing.bindThread).not.toHaveBeenCalled();
});

test.each(["verifyBoundary", "readScopedCredential"] as const)(
  "bounds a synchronous %s failure before opening the SDK home",
  async (port) => {
    const { request, ports, calls, parent, bindThread } = await liveFixture();
    const fail = () => {
      throw new Error("synthetic private raw error");
    };
    const result = await createLiveCodexAdapter({
      ...ports,
      [port]: fail,
    }).start(request);
    expect(result).toMatchObject({
      kind: "not-started",
      reason:
        port === "verifyBoundary"
          ? "isolation-unverified"
          : "credential-unavailable",
      startedAt: null,
      exit: "not-started",
    });
    expect(JSON.stringify(result)).not.toContain("synthetic private raw error");
    expect(calls).toEqual(port === "readScopedCredential" ? ["claim"] : []);
    expect(
      (await readdir(parent)).filter((name) =>
        name.startsWith("runner-codex-"),
      ),
    ).toEqual([]);
    expect(ports.recordArtifactIdentity).not.toHaveBeenCalled();
    expect(bindThread).not.toHaveBeenCalled();
    if (port === "readScopedCredential")
      expect(result.artifacts).toMatchObject({
        reservationId: "reservation",
        identity: null,
      });
  },
);

const conflictMode = {
  kind: "conflict",
  version: 1,
  previewId: "preview",
} as const;

test.each(["proposal", "question"] as const)(
  "returns a versioned conflict %s as bound untrusted evidence",
  async (kind) => {
    // given: a conflict reservation with a write-capable application worktree
    const proposed = conflictResult(kind, {
      planRef: "approved-plan",
      previewId: "preview",
      assignmentId: "assignment",
      attemptId: "attempt-conflict",
      taskHead: tree,
    });
    const { request, ports, bindThread, evidence } = await liveFixture(
      "conflict-wire:" + JSON.stringify(proposed),
      "conflict-resolution",
      conflictMode,
    );
    expect(request.assignment.worktree.access).toBe("write");
    evidence("stopped", "durably-recorded");
    // when: the locked SDK uses the trusted schema and read-only projection
    const adapter = createLiveCodexAdapter(ports);
    const observed = await adapter.start(request);
    // then: only bounded wire evidence is returned for F5b's fresh decoding
    expect(observed).toMatchObject({
      kind: "completed",
      exit: "stopped",
      output: { kind, wire: JSON.stringify({ result: proposed }) },
    });
    expect(bindThread).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        attemptId: "attempt-conflict",
        reservationId: "reservation",
        outputMode: conflictMode,
      }),
    );
    const codexHome = join(observed.artifacts!.directory, "codex");
    const runtime = JSON.parse(
      await readFile(join(codexHome, "synthetic-process.json"), "utf8"),
    );
    expect(runtime.schema).toEqual(conflictSchema);
    expect(await readFile(join(codexHome, "config.toml"), "utf8")).toContain(
      JSON.stringify(request.projection.directory) + ' = "read"',
    );
  },
);

test("rejects conflict modes outside the exact read-only assignment and boundary", async () => {
  const assigned = await liveFixture(
    "conflict",
    "conflict-resolution",
    conflictMode,
  );
  const worker = await setup("conflict", "implementer", conflictMode);
  const { outputMode: _, ...noMode } = assigned.request;
  const adapter = createLiveCodexAdapter(assigned.ports);
  for (const request of [
    noMode,
    worker.request,
    {
      ...assigned.request,
      outputMode: { ...conflictMode, previewId: "stale-preview" },
    },
    {
      ...assigned.request,
      projection: { ...assigned.request.projection, access: "write" as const },
    },
  ]) {
    expect(await adapter.start(request)).toMatchObject({
      kind: "not-started",
      reason: "invalid-request",
    });
  }
  expect(
    await createLiveCodexAdapter({
      ...assigned.ports,
      verifyBoundary: async () => ({
        ...assigned.boundary,
        projection: { ...assigned.request.projection, access: "write" },
      }),
    }).start(assigned.request),
  ).toMatchObject({ kind: "not-started", reason: "isolation-unverified" });
  const { conflictOutputSchema: _schema, ...unconfigured } = assigned.ports;
  expect(
    await createLiveCodexAdapter(unconfigured).start(assigned.request),
  ).toMatchObject({
    kind: "not-started",
    reason: "conflict-schema-unavailable",
  });
  expect(assigned.ports.claimReservedLaunch).not.toHaveBeenCalled();
});

test("rejects a resolution claim in the conflict proposal mode", async () => {
  const { request, adapter } = await setup(
    "conflict",
    "conflict-resolution",
    conflictMode,
  );
  expect(await adapter.start(request)).toMatchObject({
    kind: "unknown",
    reason: "invalid-output",
    exit: "stopped",
  });
});
