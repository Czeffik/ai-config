import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { containsCredential } from "../../domain/contract-values.js";
import {
  prepareLocalContextRequest,
  type LocalRequestedSettings,
} from "../../domain/local-context.js";
import type { Request as BranchRequest } from "../../domain/local-types.js";
import type {
  LocalLaunchBoundary,
  LocalLaunchResult,
} from "../../domain/local-budget.js";
import {
  containsHistoryCredential,
  byteLength,
  historyLimits,
} from "../../domain/review/history/bounds.js";
import type { PrivateReportWriter } from "../review-history/store.js";
import { localUsageFields } from "../../domain/local-review-history.js";
import type { Ports, Request, Role } from "../../domain/local.js";
import {
  estimateLocalUsage,
  type RateSnapshot,
} from "../../domain/usage/api-equivalent.js";
import { addAmounts } from "../../domain/usage/decimal.js";
import { localBudgetText } from "../../interfaces/cli/local.js";
import { runLocalCodex } from "../codex/local.js";
import type { TokenUsage } from "../codex/protocol.js";
import type { prepareLocalExperimentContext } from "./local-context.js";
import { hash } from "./repository.js";

type LocalContext = ReturnType<typeof prepareLocalExperimentContext>;
export type LocalTeam = Readonly<Record<Role, LocalRequestedSettings>>;
type Projection = Pick<
  Extract<ReturnType<typeof prepareLocalContextRequest>, { kind: "ready" }>,
  | "attempt"
  | "projectionDigest"
  | "policyDigest"
  | "variantDigest"
  | "instructionBytes"
  | "templateBytes"
  | "promptBytes"
>;
type Call = Partial<Projection> & {
  attemptId: string;
  role: Role;
  taskId: string;
  provider: "codex";
  requested: LocalRequestedSettings;
  actualModel: null;
  actualEffort: null;
  sessionId: string | null;
  start: string | null;
  end: string | null;
  durationMs: number | null;
  status: "reserved" | "not-started" | "failed" | "completed";
  reason: string | null;
  recordingFailure: string | null;
  usageKnown: boolean | null;
  usage: TokenUsage | null;
  apiEquivalent: ReturnType<typeof estimateLocalUsage> | null;
  exit: number | null;
  signal: NodeJS.Signals | null;
};

export function localTotals(
  calls: readonly (Pick<Call, "usage" | "apiEquivalent"> &
    Partial<Pick<Call, "status">>)[],
) {
  const started = calls.filter(
    ({ status }) => status !== "not-started" && status !== "reserved",
  );
  const known = Object.fromEntries(
    localUsageFields.map((field) => {
      const values = started.flatMap(({ usage }) =>
        usage?.[field] == null ? [] : [usage[field]],
      );
      const sum = values.reduce((total, value) => total + value, 0);
      return [field, values.length && Number.isSafeInteger(sum) ? sum : null];
    }),
  ) as TokenUsage;
  function total(field: keyof TokenUsage) {
    return started.every(({ usage }) => usage?.[field] != null)
      ? known[field]
      : null;
  }
  const amounts = started.flatMap(({ apiEquivalent: price }) =>
    price?.kind === "estimated" ? [price.amountUsd] : [],
  );
  const knownUsd = amounts.length ? addAmounts(amounts) : null;
  return {
    inputTokens: total("inputTokens"),
    cachedInputTokens: total("cachedInputTokens"),
    cacheWriteInputTokens: total("cacheWriteInputTokens"),
    outputTokens: total("outputTokens"),
    reasoningOutputTokens: total("reasoningOutputTokens"),
    known,
    knownUsd,
    totalUsd: amounts.length === started.length ? knownUsd : null,
  };
}

export function localContextRequests(
  context: Pick<LocalContext, "prepared" | "verifyInitial" | "verifyHead">,
) {
  let first = true;
  return (request: Request) => {
    const observedHead = first ? context.verifyInitial() : context.verifyHead();
    const submission = prepareLocalContextRequest(
      context.prepared,
      request,
      {
        observedHead,
        attempt: request.attempt,
        ...(request.scopePaths === undefined
          ? {}
          : { paths: request.scopePaths }),
        templateBytes: request.templateBytes,
      },
      hash,
    );
    if (submission.kind === "rejected")
      throw Error(`Local context refused (${submission.reason}).`);
    first = false;
    return submission;
  };
}

export function localCalls(
  directory: string,
  team: LocalTeam,
  rates: readonly RateSnapshot[],
  run = runLocalCodex,
  inspection?: {
    context: LocalContext;
    verifyWorkspace: () => void;
    write: PrivateReportWriter;
  },
) {
  const project = inspection && localContextRequests(inspection.context);
  const calls: Call[] = [];
  const save = () => {
    const contents = JSON.stringify(calls, null, 2);
    if (inspection) return inspection.write("calls.json", contents);
    const next = join(directory, "calls.next.json");
    writeFileSync(next, contents, {
      mode: 0o600,
      flush: true,
    });
    renameSync(next, join(directory, "calls.json"));
  };

  function attempt(
    request: Request | BranchRequest,
    boundary: LocalLaunchBoundary | null,
  ): LocalLaunchResult {
    const unsafe = inspection ? containsHistoryCredential : containsCredential;
    const { role, taskId } = request;

    const call: Call = {
      attemptId: boundary?.attemptId ?? `branch.${calls.length + 1}`,
      role,
      taskId,
      provider: "codex",
      requested: team[role],
      actualModel: null,
      actualEffort: null,
      sessionId: null,
      start: null,
      end: null,
      durationMs: null,
      status: "reserved",
      reason: null,
      recordingFailure: null,
      usageKnown: null,
      usage: null,
      apiEquivalent: null,
      exit: null,
      signal: null,
    };
    calls.push(call);
    let output: unknown;
    let started: number | null = null;
    try {
      let { prompt, schema } = request;
      if (project && boundary) {
        if (!("attempt" in request)) throw Error("Missing role context.");
        inspection.verifyWorkspace();
        const submission = project(request);
        ({ prompt, schema } = submission.request);
        if (
          submission.promptBytes + byteLength(JSON.stringify(schema)) >
          historyLimits.packet
        )
          throw Error("packet-bound-exceeded");
        call.requested = submission.requested;
        const {
          attempt,
          projectionDigest,
          policyDigest,
          variantDigest,
          instructionBytes,
          templateBytes,
          promptBytes,
        } = submission;
        Object.assign(call, {
          attempt,
          projectionDigest,
          policyDigest,
          variantDigest,
          instructionBytes,
          templateBytes,
          promptBytes,
        });
      }
      const totals = localTotals(calls);
      process.stderr.write(
        `\n${boundary ? localBudgetText(boundary.budget) : "Local task branch"}\nInput tokens ${totals.inputTokens ?? "unknown"} · output tokens ${totals.outputTokens ?? "unknown"} · API-equivalent USD ${totals.totalUsd ?? "unknown"}\n${role} · ${call.requested.model} / ${call.requested.effort ?? "client default"}\n`,
      );
      save();
      if (unsafe(prompt))
        throw Error(
          "Possible credential in the role input. Inspect the selected files.",
        );
      const result = run(call.requested, prompt, schema, () => {
        const start = new Date().toISOString();
        const monotonicStart = performance.now();
        const admission = boundary?.admit();
        if (admission?.kind === "denied") {
          call.reason = admission.budget.reasons.join(", ") || "Launch denied.";
          return false;
        }
        call.start = start;
        started = monotonicStart;
        return true;
      });
      if (result?.kind === "not-started") {
        call.reason = result.reason;
        call.start = null;
        started = null;
      } else if (result?.kind === "observed") {
        const sessionId = result.sessionId;
        call.sessionId =
          typeof sessionId === "string" &&
          !unsafe(sessionId) &&
          (!inspection || /^[A-Za-z0-9._-]{1,256}$/u.test(sessionId))
            ? sessionId
            : null;
        call.usage = result.usage;
        call.exit = result.exit;
        call.signal = result.signal;
        if (!result.answer || unsafe(result.answer))
          throw Error(
            `No usable answer from ${role}. Inspect the private reports and working tree.`,
          );
        output = result.answer;
      }
    } catch (error) {
      call.reason =
        error instanceof Error && !unsafe(error.message)
          ? error.message
          : "The Codex attempt failed.";
    }

    call.end = new Date().toISOString();
    if (started === null) {
      call.status = "not-started";
    } else {
      call.durationMs = Math.round(performance.now() - started);
      call.status = output === undefined ? "failed" : "completed";
      call.usageKnown =
        call.usage?.inputTokens != null && call.usage?.outputTokens != null;
      call.apiEquivalent = estimateLocalUsage(
        {
          segment: {
            input: call.usage?.inputTokens ?? null,
            cachedInput: call.usage?.cachedInputTokens ?? null,
            output: call.usage?.outputTokens ?? null,
          },
          attemptStartedAt: call.start,
          observedModel: call.actualModel,
          requestedModel: call.requested.model,
        },
        rates,
      );
    }
    try {
      save();
    } catch {
      call.recordingFailure =
        "Cannot record the role attempt. Reconcile the private files before a new invocation.";
      if (started !== null) call.status = "failed";
    }
    const observation: LocalLaunchResult =
      call.status === "completed"
        ? { kind: "completed", output, usage: call.usage }
        : call.status === "failed"
          ? { kind: "failed", usage: call.usage }
          : { kind: "not-started" };
    return observation;
  }
  const launchRole: NonNullable<Ports["launchRole"]> = async (
    request,
    boundary,
  ) => attempt(request, boundary);
  // Branch starts are authorized and recorded by the task writer, including on resume.
  const askBranch = async (request: BranchRequest) => {
    const result = attempt(request, null);
    if (result.kind !== "completed") {
      const call = calls.at(-1)!;
      throw Error(
        call.recordingFailure ??
          call.reason ??
          "Local task branch launch failed.",
      );
    }
    return result.output;
  };
  return { launchRole, askBranch, calls };
}
