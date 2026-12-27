import { Codex, type ModelReasoningEffort } from "@openai/codex-sdk";
import { z } from "zod";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { freeze, type DeepReadonly } from "../../domain/contracts.js";
import {
  same,
  type ModelAssignment,
} from "../../domain/coordination/identity.js";
import {
  eventSchema,
  outputModeMatches,
  type CodexOutputMode,
  parseOutput,
  parseUsage,
  schemaFor,
  type Output,
  type TokenUsage,
} from "./protocol.js";
import { policyToml } from "./policy.js";

import {
  createArtifactHome,
  ownsArtifactHome,
  planArtifactHome,
  removeArtifactHome,
  type CodexArtifactIntent,
  type CodexArtifacts,
} from "./artifacts.js";

export type { CodexArtifactIntent, CodexArtifacts } from "./artifacts.js";
export type {
  CodexOutputMode,
  CodexCorrectionOutput,
  CodexRecheckOutput,
  CodexConflictOutput,
} from "./protocol.js";

export interface CodexRoleRequest {
  readonly reservationId: string;
  readonly assignment: ModelAssignment;
  readonly outputMode?: CodexOutputMode;
  readonly projection: Readonly<{
    directory: string;
    object: string;
    access?: "read" | "write";
  }>;
  readonly profile: Readonly<{
    id: string;
    timeoutMs: number;
    maxPromptBytes: number;
    maxOutputBytes: number;
  }>;
  readonly rules: string;
  readonly task: string;
}

export type ThreadBinding = Readonly<{
  runId: string;
  planRef: string;
  reservationId: string;
  assignmentId: string;
  attemptId: string;
  sessionId: string;
  role: ModelAssignment["role"];
  outputMode?: CodexOutputMode;
  threadId: string;
}>;

const toolCategories = {
  command_execution: "execute",
  file_change: "write",
  web_search: "read",
  mcp_tool_call: "other",
  tool_call: "other",
  collab_tool_call: "other",
} as const;
type ToolCategory = (typeof toolCategories)[keyof typeof toolCategories];
type Metrics = Readonly<{
  startedAt: string | null;
  endedAt: string;
  threadId: string | null;
  threadIdentityVerified: boolean;
  progressEvents: number;
  roleDurationMs?: number;
  queueDurationMs?: number;
  modelDurationMs?: number;
  toolCounts?: Readonly<Record<ToolCategory, number>>;

  exit: "stopped" | "unknown" | "not-started";
  observed: Readonly<{ model: null; effort: null }>;
  usage: TokenUsage | null;
  artifacts: CodexArtifacts | null;
}>;
type Outcome =
  | { kind: "completed" | "blocker"; output: Output }
  | {
      kind:
        | "failed"
        | "cancelled"
        | "disconnected"
        | "unknown"
        | "timeout"
        | "output-limit"
        | "not-started";
      reason: string;
    };
export type CodexObservation = DeepReadonly<Metrics & Outcome>;
type Stream = {
  frames: number;
  threadId: string | null;
  threadAmbiguous: boolean;
  bound: Promise<boolean> | null;
  turnStarted: number | null;
  turnEnded: number | null;
  toolItems: Map<string, ToolCategory>;
  started: boolean;
  terminal: "completed" | "failed" | null;
  rawOutput: string | null;
  progressEvents: number;
  issue: string | null;
};

const efforts = new Set<string>([
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent",
] satisfies ModelReasoningEffort[]);
const finished = z.strictObject({
  cause: z
    .enum(["cancelled", "timeout", "output-limit", "transport"])
    .nullable(),
  exit: z.enum(["stopped", "unknown"]),
  code: z.number().int().nullable(),
  stdoutFrames: z.number().int().nonnegative().nullable().optional(),
  usage: z.unknown().optional(),
});

function toolAccess(request: CodexRoleRequest) {
  return request.outputMode?.kind === "conflict"
    ? "read"
    : request.assignment.worktree.access;
}

function validateRolePrompt(request: CodexRoleRequest) {
  const { assignment, profile, projection } = request;
  if (
    !outputModeMatches(assignment, request.outputMode) ||
    !request.reservationId ||
    !assignment.attemptId ||
    assignment.attemptId !== assignment.worktree.attemptId ||
    assignment.profileId !== profile.id ||
    assignment.toolPolicy !== "restricted-v1" ||
    assignment.requested.provider !== "openai" ||
    assignment.requested.client !== "codex" ||
    !assignment.requested.model.trim() ||
    !efforts.has(assignment.requested.effort) ||
    !isAbsolute(projection.directory) ||
    projection.directory === assignment.worktree.path ||
    projection.directory === assignment.repository ||
    projection.object !== assignment.input ||
    (request.outputMode?.kind === "conflict" && projection.access !== "read") ||
    (projection.access !== undefined &&
      projection.access !== toolAccess(request)) ||
    assignment.worktree.access !==
      (assignment.role === "reviewer" ? "read" : "write") ||
    !Object.values({
      timeout: profile.timeoutMs,
      prompt: profile.maxPromptBytes,
      output: profile.maxOutputBytes,
    }).every((limit) => Number.isSafeInteger(limit) && limit > 0) ||
    profile.timeoutMs >= 2 ** 31 - 1
  )
    return null;
  const prompt = JSON.stringify({
    role: assignment.role,
    outputMode: request.outputMode,
    subject: assignment.input,
    files: assignment.files,
    rules: request.rules,
    task: request.task,
  });
  return Buffer.byteLength(prompt) <= profile.maxPromptBytes ? prompt : null;
}

function noStart(
  reason: string,
  artifacts: CodexArtifacts | null = null,
): CodexObservation {
  return freeze({
    kind: "not-started",
    reason,
    startedAt: null,
    endedAt: new Date().toISOString(),
    threadId: null,
    threadIdentityVerified: false,
    progressEvents: 0,
    exit: "not-started",
    observed: { model: null, effort: null },
    usage: null,
    artifacts,
  });
}

interface TestTransport {
  readonly executable: string;
  readonly temporaryDirectory: string;
  /** Source tests can point Node to the same launcher before the package build. */
  readonly launcher?: string;
  readonly loopbackResponses?: string;
  readonly conflictOutputSchema?: Readonly<Record<string, unknown>>;
  readonly bindThread: (identity: ThreadBinding) => Promise<boolean>;
}

interface Transport extends TestTransport {
  readonly apiKey: string;
  readonly confirmExit?: () => Promise<boolean>;
  readonly custody?: Readonly<{
    intent: CodexArtifactIntent;
    recordIdentity: (artifacts: CodexArtifacts) => Promise<boolean>;
  }>;
}

export interface CodexRoleBoundary {
  readonly reservationId: string;
  readonly assignment: ModelAssignment;
  readonly outputMode?: CodexOutputMode;
  readonly profile: CodexRoleRequest["profile"];
  readonly projection: CodexRoleRequest["projection"];
  readonly version: "0.180.0";
  readonly executable: string;
  readonly temporaryDirectory: string;
  /** Confirm termination of the owned runtime, including all tool descendants. */
  readonly confirmExit: () => Promise<boolean>;
}

export interface CodexLivePorts {
  /** The application-owned version 1 resolve-conflict wire schema. */
  readonly conflictOutputSchema?: Readonly<Record<string, unknown>>;
  /** Verify current policy, isolated projection and owned-process containment. */
  readonly verifyBoundary: (
    request: CodexRoleRequest,
  ) => Promise<CodexRoleBoundary | null>;
  /** Atomically claim the launch and record its exact pending home before mkdir. */
  readonly claimReservedLaunch: (
    request: CodexRoleRequest,
    intent: CodexArtifactIntent,
  ) => Promise<boolean>;
  /** Bind the new directory identity to the current pending intent before setup. */
  readonly recordArtifactIdentity: (
    artifacts: CodexArtifacts,
  ) => Promise<boolean>;
  /** Load durable release authority for the exact artifact, including reconciliation when required. */
  readonly readArtifactDisposition: (
    artifacts: CodexArtifacts,
  ) => Promise<Readonly<{
    artifacts: CodexArtifacts;
    disposition: ArtifactDisposition;
  }> | null>;
  /** Independently observe current absence of owned runtime processes, including tool descendants. */
  readonly observeArtifactExit: (
    artifacts: CodexArtifacts,
  ) => Promise<Readonly<{
    artifacts: CodexArtifacts;
    exit: "not-started" | "stopped";
  }> | null>;
  readonly readScopedCredential: (
    request: CodexRoleRequest,
  ) => Promise<string | null>;
  readonly bindThread: (identity: ThreadBinding) => Promise<boolean>;
  readonly launcher?: string;
}

type ArtifactDisposition = "durably-recorded" | "reconciled";

function artifactAttempt(request: CodexRoleRequest) {
  const a = request.assignment;
  return {
    runId: a.runId,
    planRef: a.planRef,
    reservationId: request.reservationId,
    assignmentId: a.id,
    attemptId: a.attemptId,
    sessionId: a.sessionId,
  };
}

function decodeStreamEvent(raw: unknown) {
  if (
    raw &&
    typeof raw === "object" &&
    "type" in raw &&
    raw.type === "runner.invalid-event"
  ) {
    return {
      success: false as const,
      issue: "invalid-event",
      threadAmbiguous: false,
    };
  }
  const event = eventSchema.safeParse(raw);
  if (!event.success) {
    const knownFields = [
      "type",
      "thread_id",
      "usage",
      "error",
      "message",
      "item",
      "id",
      "phase",
    ];
    const field = event.error.issues[0]?.path
      .filter((part) => typeof part === "string" && knownFields.includes(part))
      .join(".");
    const tag = z
      .object({
        type: z.enum([
          "thread.started",
          "turn.started",
          "turn.completed",
          "turn.failed",
          "item.started",
          "item.updated",
          "item.completed",
          "error",
        ]),
      })
      .safeParse(raw);
    return {
      success: false as const,
      threadAmbiguous: tag.success && tag.data.type === "thread.started",
      issue: `invalid-event:${tag.success ? tag.data.type : "unknown"}:${field || "shape"}`,
    };
  }
  return event;
}

async function consume(
  events: AsyncGenerator<unknown>,
  stream: Stream,
  bind: (threadId: string) => Promise<boolean>,
) {
  for await (const raw of events) {
    stream.frames++;
    const event = decodeStreamEvent(raw);
    if (!event.success) {
      if (event.threadAmbiguous) stream.threadAmbiguous = true;
      stream.issue ??= event.issue;
      continue;
    }
    const e = event.data;
    // Keep thread authority separate from the first stream error or process cause.
    const repeatedThread =
      e.type === "thread.started" &&
      (stream.threadId !== null || stream.started);
    if (repeatedThread) stream.threadAmbiguous = true;
    if (stream.terminal !== null) {
      stream.issue ??= "trailing-event";
      continue;
    }
    if (e.type === "thread.started") {
      if (repeatedThread) stream.issue ??= "thread-binding";
      else {
        stream.threadId = e.thread_id;
        stream.bound = Promise.resolve()
          .then(() => bind(e.thread_id))
          .catch(() => false);
      }
    } else if (e.type === "error") {
      stream.issue ??= "stream-error";
    } else if (
      stream.threadId &&
      !stream.started &&
      e.type === "item.completed" &&
      e.item.type === "error" &&
      typeof e.item.message === "string"
    ) {
      // The locked native CLI can report a nonfatal startup item after
      // thread.started, before the turn. It carries no terminal authority.
      stream.progressEvents++;
    } else if (
      !stream.threadId ||
      (e.type === "turn.started" ? stream.started : !stream.started)
    ) {
      stream.issue ??= "event-order";
    } else if (e.type === "turn.started") {
      stream.started = true;
      stream.turnStarted = performance.now();
    } else if (e.type === "turn.failed" || e.type === "turn.completed") {
      stream.terminal = e.type === "turn.failed" ? "failed" : "completed";
      stream.turnEnded = performance.now();
    } else if (e.type === "item.completed" && e.item.type === "agent_message") {
      if (typeof e.item.text !== "string") stream.issue ??= "invalid-message";
      else if (e.item.phase === undefined || e.item.phase === "final_answer")
        stream.rawOutput = e.item.text;
      else stream.progressEvents++;
    } else if (e.type.startsWith("item.")) {
      stream.progressEvents++;
      if (
        e.type === "item.completed" &&
        Object.hasOwn(toolCategories, e.item.type)
      ) {
        const category =
          toolCategories[e.item.type as keyof typeof toolCategories];
        const prior = stream.toolItems.get(e.item.id);
        if (prior && prior !== category)
          stream.issue ??= "conflicting-tool-item";
        stream.toolItems.set(e.item.id, category);
      }
    }
  }
}

const quote = (part: string) => "'" + part.replaceAll("'", "'\\''") + "'";

async function createProcessFiles(
  directory: string,
  transport: TestTransport,
  request: CodexRoleRequest,
) {
  const codexHome = join(directory, "codex");
  const scratch = join(directory, "tmp");
  await mkdir(codexHome, { mode: 0o700 });
  await mkdir(scratch, { mode: 0o700 });
  const executable = join(directory, "sdk-exec");
  const launcher =
    transport.launcher ??
    fileURLToPath(new URL("./launcher.js", import.meta.url));
  await writeFile(
    executable,
    `#!/bin/sh\ncd ${quote(directory)} || exit 1\nexec ${quote(process.execPath)} ${quote(launcher)} ${quote(transport.executable)} ${quote(directory)} "$@"\n`,
    { mode: 0o700, flag: "wx" },
  );
  await writeFile(
    join(codexHome, "config.toml"),
    policyToml(
      request.projection.directory,
      toolAccess(request),
      transport.loopbackResponses,
    ),
    { mode: 0o600, flag: "wx" },
  );
  return {
    executable,
    env: {
      HOME: directory,
      CODEX_HOME: codexHome,
      TMPDIR: scratch,
      PATH: "/usr/bin:/bin",
      PWD: directory,
      ...(transport.loopbackResponses === undefined
        ? {}
        : {
            HTTP_PROXY: "http://127.0.0.1:0",
            HTTPS_PROXY: "http://127.0.0.1:0",
            ALL_PROXY: "http://127.0.0.1:0",
            NO_PROXY: "127.0.0.1",
          }),
    },
  };
}

function decodeExit(contents: string) {
  return finished.parse(JSON.parse(contents));
}

async function readExit(directory: string) {
  for (let checks = 0; checks < 20; checks++) {
    try {
      return decodeExit(await readFile(join(directory, "exit.json"), "utf8"));
    } catch {
      await delay(20);
    }
  }
  return null;
}

async function verifyRuntimeExit(confirmExit: () => Promise<boolean>) {
  const window = new AbortController();
  try {
    // Exit verification starts after the launcher stops. It still needs
    // time to observe the owned runtime when the execution watchdog expired.
    const observed = await Promise.race([
      Promise.resolve().then(confirmExit),
      delay(900, false, { signal: window.signal }),
    ]);
    return observed === true;
  } catch {
    return false;
  } finally {
    window.abort();
  }
}

function classify(
  request: CodexRoleRequest,
  stream: Stream,
  bind: boolean,
  sdk: "ended" | "disconnected" | "malformed" | "deadline",
  process: z.infer<typeof finished> | null,
) {
  if (
    process?.cause === "timeout" ||
    process?.cause === "cancelled" ||
    process?.cause === "output-limit"
  ) {
    return {
      outcome: { kind: process.cause, reason: process.cause },
      usage: null,
    } as const;
  }
  if (sdk === "deadline") {
    return {
      outcome: { kind: "timeout", reason: "timeout" },
      usage: null,
    } as const;
  }
  if (stream.issue === "thread-binding" || (stream.threadId && !bind)) {
    return {
      outcome: { kind: "unknown", reason: "thread-binding" },
      usage: null,
    } as const;
  }
  if (
    !stream.issue &&
    stream.threadId &&
    stream.terminal === "failed" &&
    process?.exit === "stopped" &&
    process.cause === null &&
    ((sdk === "ended" && process.code === 0) ||
      (sdk === "disconnected" && process.code === 1))
  ) {
    return {
      outcome: { kind: "failed", reason: "turn-failed" },
      usage: null,
    } as const;
  }
  if (stream.issue === "stream-error" || sdk === "disconnected") {
    return {
      outcome: { kind: "disconnected", reason: "transport" },
      usage: null,
    } as const;
  }
  if (
    stream.issue ||
    sdk !== "ended" ||
    process?.exit !== "stopped" ||
    process.code !== 0 ||
    !stream.threadId
  ) {
    return {
      outcome: { kind: "unknown", reason: stream.issue ?? sdk },
      usage: null,
    } as const;
  }
  const output = parseOutput(
    request.assignment,
    request.outputMode,
    stream.rawOutput,
  );
  const usage = parseUsage(process.usage);
  if (stream.terminal !== "completed" || output === null || !usage.valid) {
    const reason =
      stream.terminal !== "completed"
        ? "missing-terminal"
        : !usage.valid
          ? "invalid-usage"
          : "invalid-output";
    return {
      outcome: { kind: "unknown", reason },
      usage:
        stream.terminal === "completed" && usage.valid ? usage.usage : null,
    } as const;
  }
  return {
    outcome: {
      kind: output.kind === "blocker" ? "blocker" : "completed",
      output,
    },
    usage: usage.usage,
  } as const;
}

/**
 * Exercise the locked SDK against a trusted offline executable only. This
 * interface uses a fixed synthetic key and carries no production authority.
 */
export function createOfflineCodexAdapter(transport: TestTransport) {
  if (transport.loopbackResponses !== undefined) {
    const endpoint = new URL(transport.loopbackResponses);
    if (!/^http:\/\/127\.0\.0\.1:[1-9]\d*\/v1$/.test(endpoint.href)) {
      throw new Error(
        "The offline Responses fixture requires an explicit IPv4 loopback endpoint",
      );
    }
  }
  return createRoleAdapter({
    ...transport,
    apiKey: "synthetic-offline-sdk-key",
  });
}

function conflictSchemaFor(
  schema: Readonly<Record<string, unknown>> | undefined,
) {
  return schema?.type === "object"
    ? freeze(structuredClone(schema))
    : undefined;
}

function createRoleAdapter(transport: Transport) {
  const conflictOutputSchema = conflictSchemaFor(
    transport.conflictOutputSchema,
  );
  const attempted = new Set<string>();
  const homes = new Map<
    string,
    { artifacts: CodexArtifacts; stopped: boolean; uncertain: boolean }
  >();

  async function start(
    command: CodexRoleRequest,
    signal?: AbortSignal,
  ): Promise<CodexObservation> {
    const request = transport.custody
      ? command
      : freeze(structuredClone(command));
    const prompt = validateRolePrompt(request);
    if (prompt === null) return noStart("invalid-request");
    if (request.outputMode?.kind === "conflict" && !conflictOutputSchema)
      return noStart("conflict-schema-unavailable");
    if (signal?.aborted) return noStart("cancelled");
    const { assignment, reservationId } = request;
    const key = JSON.stringify([assignment.runId, reservationId]);
    if (attempted.has(key)) return noStart("reservation-used");
    attempted.add(key);
    let artifacts: CodexArtifacts | null = null;
    let prepared: Awaited<ReturnType<typeof createProcessFiles>>;
    try {
      const intent =
        transport.custody?.intent ??
        (await planArtifactHome(
          transport.temporaryDirectory,
          artifactAttempt(request),
        ));
      artifacts = freeze({ ...intent, identity: null });
      const home = await createArtifactHome(intent);
      artifacts = home;
      const custody = transport.custody;
      if (custody) {
        const bound = await Promise.resolve()
          .then(() => custody.recordIdentity(home))
          .catch(() => false);
        if (!bound) return noStart("custody-unverified", home);
      }
      if (signal?.aborted) {
        if (!custody)
          homes.set(home.directory, {
            artifacts: home,
            stopped: true,
            uncertain: false,
          });
        return noStart("cancelled", home);
      }
      if (!(await ownsArtifactHome(home)))
        return noStart("custody-unverified", home);
      prepared = await createProcessFiles(
        artifacts.directory,
        transport,
        request,
      );
      await writeFile(
        join(artifacts.directory, "limits.json"),
        JSON.stringify({
          deadline: Date.now() + request.profile.timeoutMs,
          outputBytes: request.profile.maxOutputBytes,
        }),
        { mode: 0o600, flag: "wx" },
      );
      if (!(await ownsArtifactHome(home)))
        return noStart("custody-unverified", home);
    } catch {
      if (!transport.custody && artifacts?.identity)
        homes.set(artifacts.directory, {
          artifacts,
          stopped: true,
          uncertain: false,
        });
      return noStart("runtime-setup-failed", artifacts);
    }
    const { directory } = artifacts;
    const { executable, env } = prepared;
    const stream: Stream = {
      frames: 0,
      threadId: null,
      threadAmbiguous: false,
      bound: null,
      started: false,
      turnStarted: null,
      turnEnded: null,
      toolItems: new Map(),
      terminal: null,
      rawOutput: null,
      issue: null,
      progressEvents: 0,
    };
    const startedAt = new Date().toISOString();
    const processStart = performance.now();
    let stopRequested = false;
    const requestStop = (reason: "cancelled" | "timeout" | "transport") => {
      if (stopRequested) return;
      stopRequested = true;
      void writeFile(join(directory, `stop-${reason}`), "", {
        mode: 0o600,
        flag: "wx",
      }).catch(() => {});
    };
    const cancel = () => requestStop("cancelled");
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();

    let watchdog: NodeJS.Timeout | undefined;
    const deadline = new Promise<"deadline">((resolve) => {
      // Keep the execution deadline and launcher grace independently
      // representable as Node timer delays.
      watchdog = setTimeout(() => {
        watchdog = setTimeout(() => resolve("deadline"), 900);
      }, request.profile.timeoutMs);
    });
    try {
      const thread = new Codex({
        codexPathOverride: executable,
        env,
        apiKey: transport.apiKey,
        ...(transport.confirmExit
          ? {}
          : { baseUrl: transport.loopbackResponses ?? "http://127.0.0.1:0" }),
      }).startThread({
        model: assignment.requested.model,
        modelReasoningEffort: assignment.requested
          .effort as ModelReasoningEffort,
        workingDirectory: request.projection.directory,
        webSearchMode: "disabled",
        approvalPolicy: "never",
        skipGitRepoCheck: true,
      });
      const turn = thread.runStreamed(prompt, {
        outputSchema:
          request.outputMode?.kind === "conflict"
            ? conflictOutputSchema
            : schemaFor(assignment.role, request.outputMode),
      });
      const invocation = turn
        .then(({ events }) =>
          consume(events, stream, (threadId) =>
            transport.bindThread({
              runId: assignment.runId,
              planRef: assignment.planRef,
              reservationId,
              assignmentId: assignment.id,
              attemptId: assignment.attemptId,
              sessionId: assignment.sessionId,
              role: assignment.role,
              ...(request.outputMode ? { outputMode: request.outputMode } : {}),
              threadId,
            }),
          ),
        )
        .then(
          () => "ended" as const,
          (error: unknown) => {
            const message = error instanceof Error ? error.message : "";
            if (message.startsWith("Failed to parse item:"))
              return "malformed" as const;
            // The locked SDK reports the launcher's nonzero exit after reading EOF.
            if (message.startsWith("Codex Exec exited with code 1:"))
              return "nonzero" as const;
            return "disconnected" as const;
          },
        );
      const streamResult = await Promise.race([invocation, deadline]);
      const sdk = streamResult === "nonzero" ? "disconnected" : streamResult;
      if (sdk === "deadline") requestStop("timeout");
      const confirmation = await readExit(directory);
      const bound = stream.bound
        ? await Promise.race([stream.bound, deadline])
        : false;
      const stopped =
        confirmation?.exit === "stopped" &&
        (!transport.confirmExit ||
          (await verifyRuntimeExit(transport.confirmExit)));
      const matchesBoundThread =
        bound === true && thread.id === stream.threadId;
      const consumedStdout =
        (streamResult === "ended" || streamResult === "nonzero") &&
        confirmation?.stdoutFrames === stream.frames;
      const threadIdentityVerified =
        matchesBoundThread &&
        consumedStdout &&
        !stream.threadAmbiguous &&
        stream.issue === null;
      const { outcome, usage } =
        !transport.confirmExit || stopped
          ? classify(request, stream, matchesBoundThread, sdk, confirmation)
          : {
              outcome: {
                kind: "unknown",
                reason: "termination-unverified",
              } as const,
              usage: null,
            };
      const uncertain = !["completed", "blocker", "failed"].includes(
        outcome.kind,
      );
      if (!transport.custody)
        homes.set(directory, { artifacts, stopped, uncertain });
      const measured =
        stopped &&
        sdk === "ended" &&
        threadIdentityVerified &&
        stream.turnStarted !== null &&
        stream.turnEnded !== null;
      const toolCounts = { read: 0, write: 0, execute: 0, other: 0 };
      if (measured)
        for (const category of stream.toolItems.values())
          toolCounts[category]++;
      return freeze({
        ...outcome,
        ...(stopped && {
          roleDurationMs: Math.floor(performance.now() - processStart),
        }),
        ...(measured && {
          queueDurationMs: Math.floor(stream.turnStarted! - processStart),
          modelDurationMs: Math.floor(stream.turnEnded! - stream.turnStarted!),
          toolCounts,
        }),
        startedAt,
        endedAt: new Date().toISOString(),
        threadId: stream.threadId,
        threadIdentityVerified,
        progressEvents: stream.progressEvents,
        usage,
        artifacts,
        exit: stopped ? "stopped" : "unknown",
        observed: { model: null, effort: null },
      });
    } catch {
      requestStop("transport");
      return freeze({
        kind: "unknown",
        reason: "sdk-bridge-failed",
        startedAt,
        endedAt: new Date().toISOString(),
        threadId: stream.threadId,
        threadIdentityVerified: false,
        progressEvents: stream.progressEvents,
        usage: null,
        artifacts,
        exit: "unknown",
        observed: { model: null, effort: null },
      });
    } finally {
      clearTimeout(watchdog);
      signal?.removeEventListener("abort", cancel);
    }
  }

  async function release(
    artifacts: CodexArtifacts,
    disposition: ArtifactDisposition,
  ) {
    const home = homes.get(artifacts.directory);
    if (
      !home?.stopped ||
      !same(home.artifacts, artifacts) ||
      (home.uncertain && disposition !== "reconciled")
    )
      return false;
    const removed = await removeArtifactHome(home.artifacts);
    if (removed) homes.delete(artifacts.directory);
    return removed;
  }

  return { start, release };
}

function validLaunchBoundary(
  boundary: CodexRoleBoundary | null,
  request: CodexRoleRequest,
): boundary is CodexRoleBoundary {
  return (
    !!boundary &&
    boundary.version === "0.180.0" &&
    boundary.reservationId === request.reservationId &&
    same(boundary.assignment, request.assignment) &&
    same(boundary.outputMode, request.outputMode) &&
    same(boundary.profile, request.profile) &&
    same(boundary.projection, request.projection) &&
    isAbsolute(boundary.executable) &&
    isAbsolute(boundary.temporaryDirectory)
  );
}

/** Compose only with trusted infrastructure, after independent host verification. */
export function createLiveCodexAdapter(ports?: CodexLivePorts) {
  const conflictOutputSchema = conflictSchemaFor(ports?.conflictOutputSchema);
  return {
    async start(
      command: CodexRoleRequest,
      signal?: AbortSignal,
    ): Promise<CodexObservation> {
      const request = freeze(structuredClone(command));
      if (validateRolePrompt(request) === null)
        return noStart("invalid-request");
      if (signal?.aborted) return noStart("cancelled");
      if (!ports) return noStart("isolation-unverified");
      if (request.outputMode?.kind === "conflict" && !conflictOutputSchema)
        return noStart("conflict-schema-unavailable");
      const boundary = await Promise.resolve()
        .then(() => ports.verifyBoundary(request))
        .catch(() => null);
      if (!validLaunchBoundary(boundary, request))
        return noStart("isolation-unverified");
      if (signal?.aborted) return noStart("cancelled");
      const intent = await planArtifactHome(
        boundary.temporaryDirectory,
        artifactAttempt(request),
      ).catch(() => null);
      if (!intent) return noStart("isolation-unverified");
      if (signal?.aborted) return noStart("cancelled");
      const claimed = await Promise.resolve()
        .then(() => ports.claimReservedLaunch(request, intent))
        .catch(() => null);
      if (claimed !== true)
        return noStart(
          claimed === false ? "reservation-used" : "reservation-unverified",
        );
      const pending = freeze({ ...intent, identity: null });
      if (signal?.aborted) return noStart("cancelled", pending);
      const apiKey = await Promise.resolve()
        .then(() => ports.readScopedCredential(request))
        .catch(() => null);
      if (!apiKey || /\s/.test(apiKey) || apiKey.includes("\0"))
        return noStart("credential-unavailable", pending);
      if (signal?.aborted) return noStart("cancelled", pending);
      const adapter = createRoleAdapter({
        apiKey,
        executable: boundary.executable,
        temporaryDirectory: boundary.temporaryDirectory,
        ...(conflictOutputSchema ? { conflictOutputSchema } : {}),
        confirmExit: () => boundary.confirmExit(),
        custody: {
          intent,
          recordIdentity: (artifacts) =>
            ports.recordArtifactIdentity(artifacts),
        },
        bindThread: (identity) => ports.bindThread(identity),
        ...(ports.launcher ? { launcher: ports.launcher } : {}),
      });
      return adapter.start(request, signal);
    },
    async release(artifacts: CodexArtifacts, disposition: ArtifactDisposition) {
      if (!ports || !artifacts.identity) return false;
      try {
        const authority = await ports.readArtifactDisposition(artifacts);
        if (
          !authority ||
          authority.disposition !== disposition ||
          !same(authority.artifacts, artifacts)
        )
          return false;
        const observed = await ports.observeArtifactExit(authority.artifacts);
        if (
          !observed ||
          (observed.exit !== "stopped" && observed.exit !== "not-started") ||
          !same(observed.artifacts, authority.artifacts)
        )
          return false;
        return await removeArtifactHome(authority.artifacts);
      } catch {
        return false;
      }
    },
  };
}
