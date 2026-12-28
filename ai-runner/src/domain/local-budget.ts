import { z } from "zod";
import { freeze, type DeepReadonly } from "./contract-values.js";
import {
  localUsageFields,
  type LocalRole,
  type LocalUsage,
  type ReviewAttempt,
  type ReviewPhase,
} from "./local-review-history.js";
import type { ReviewProgressFacts } from "./local-review-policy.js";

export type { LocalUsage } from "./local-review-history.js";

import { maxTasks as maxLocalTasks } from "./local-java.js";
export { maxLocalTasks };
const limitsSchema = z.strictObject({
  planRevisions: z.int().min(0).max(3).optional(),
  codeCorrections: z.int().min(0).max(4).optional(),
  maxCalls: z.int().min(0).max(22).optional(),
  maxElapsedSeconds: z.int().min(0).optional(),
});
export type LocalLimits = z.output<typeof limitsSchema>;

function validateLocalLimits(input: unknown): LocalLimits | null {
  if (input === undefined) return {};
  if (!input || typeof input !== "object") return null;
  const prototype = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null) return null;
  for (const key of Reflect.ownKeys(input)) {
    const property = Object.getOwnPropertyDescriptor(input, key);
    if (
      typeof key !== "string" ||
      !Object.hasOwn(limitsSchema.shape, key) ||
      !property?.enumerable ||
      property.value === undefined
    )
      return null;
  }
  const parsed = limitsSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

export function resolveLocalLimits(input?: unknown) {
  const validated = validateLocalLimits(input);
  if (!validated) return null;
  const { planRevisions, codeCorrections, maxCalls, maxElapsedSeconds } =
    validated;
  return freeze({
    limits: {
      planRevisions: planRevisions ?? 1,
      codeCorrections: codeCorrections ?? 2,
      maxCalls: maxCalls ?? null,
      maxElapsedSeconds: maxElapsedSeconds ?? null,
    },
    origins: {
      planRevisions: planRevisions === undefined ? "default" : "settings",
      codeCorrections: codeCorrections === undefined ? "default" : "settings",
      maxCalls: maxCalls === undefined ? "derived" : "settings",
      maxElapsedSeconds:
        maxElapsedSeconds === undefined ? "absent" : "settings",
    },
  } as const);
}

type ResolvedLimits = NonNullable<ReturnType<typeof resolveLocalLimits>>;
export type LocalBudgetOptions = Readonly<{
  limits?: unknown;
  nowMs?: () => number;
  startedAtMs?: number;
}>;

type AttemptObservation = ReviewAttempt & Readonly<{ runId: string }>;
const roles = [
  "analyst",
  "planner",
  "planReviewer",
  "implementer",
  "codeReviewer",
  "corrector",
] as const;
const observationId = z
  .string()
  .refine(
    (id) => id.length > 0 && id === id.trim() && !/[\p{Cc}\p{Cf}]/u.test(id),
  );
const observedCounter = z.int().nonnegative().nullable().optional();
const observedUsage = z.strictObject({
  inputTokens: observedCounter,
  cachedInputTokens: observedCounter,
  cacheWriteInputTokens: observedCounter,
  outputTokens: observedCounter,
  reasoningOutputTokens: observedCounter,
});
const attemptObservations = z.array(
  z.strictObject({
    runId: observationId,
    attemptId: observationId,
    role: z.enum(roles),
    status: z.enum(["completed", "failed", "not-started"]),
    usageKnown: z.boolean().nullable(),
    usage: observedUsage.nullable().optional(),
  }),
);

function validateAttemptObservations(input: unknown) {
  const parsed = attemptObservations.safeParse(input);
  if (!parsed.success) return null;
  for (const { status, usageKnown, usage } of parsed.data) {
    if (status === "not-started") {
      if (usageKnown !== null || usage != null) return null;
    } else if (
      usageKnown === null ||
      (usage &&
        usageKnown !==
          (usage.inputTokens != null && usage.outputTokens != null))
    ) {
      return null;
    }
  }
  return parsed.data;
}

function normalizeUsage(
  usage: z.output<typeof observedUsage> | null | undefined,
) {
  return Object.fromEntries(
    localUsageFields.map((field) => {
      const value = usage?.[field];
      return [
        field,
        typeof value === "number" && Number.isSafeInteger(value) && value >= 0
          ? value
          : null,
      ] as const;
    }),
  ) as Record<(typeof localUsageFields)[number], number | null>;
}

export function reconcileLocalAttempts(input: unknown) {
  const observations = validateAttemptObservations(input);
  if (!observations) return { kind: "conflict" } as const;
  const seen = new Map<string, AttemptObservation>();
  for (const {
    runId,
    attemptId,
    role,
    status,
    usageKnown,
    usage,
  } of observations) {
    const key = JSON.stringify([runId, attemptId]);
    const previous = seen.get(key);
    if (
      previous &&
      (previous.role !== role ||
        previous.status !== status ||
        previous.usageKnown !== usageKnown ||
        JSON.stringify(normalizeUsage(previous.usage)) !==
          JSON.stringify(normalizeUsage(usage)))
    )
      return { kind: "conflict" } as const;
    seen.set(key, {
      runId,
      attemptId,
      role,
      status,
      usageKnown,
      usage: usage ? normalizeUsage(usage) : null,
    });
  }
  const attempts = [...seen.values()];
  return freeze({
    kind: "accepted",
    attempts,
    starts: attempts.filter(({ status }) => status !== "not-started").length,
  } as const);
}

function usageTotals(attempts: readonly ReviewAttempt[]) {
  const started = attempts.filter(({ status }) => status !== "not-started");
  const known = Object.fromEntries(
    localUsageFields.map((field) => {
      const values = started.flatMap(({ usage }) =>
        usage?.[field] == null ? [] : [usage[field]],
      );
      const sum = values.reduce((total, value) => total + value, 0);
      return [
        field,
        values.length && Number.isSafeInteger(sum) ? sum : null,
      ] as const;
    }),
  );
  const total = Object.fromEntries(
    localUsageFields.map((field) => [
      field,
      started.every(({ usage }) => usage?.[field] != null)
        ? known[field]
        : null,
    ]),
  );
  return { known, total };
}

export type LocalStopReason =
  | "invalid-clock"
  | "elapsed-limit"
  | "call-limit"
  | "plan-limit"
  | "code-limit"
  | "owner-choice"
  | "unchanged-finding"
  | "new-blocker"
  | "regression"
  | "check-failure"
  | "technical-uncertainty"
  | "pre-launch-failure"
  | "attempt-conflict"
  | "missing-usage";

type CheckEvidence = Readonly<{
  passed: boolean;
  output: string;
  evidenceRef?: string;
}>;
const emptyProgress: ReviewProgressFacts = freeze({
  newBlockers: [],
  unchanged: [],
  regressions: [],
  checkStalled: false,
  checkRegression: false,
});

type Reservation = Readonly<{
  attemptId: string;
  role: LocalRole;
  state: "provisional" | "started";
}>;
export type LocalBudgetSnapshot = DeepReadonly<
  ResolvedLimits & {
    starts: number;
    maximumCalls: number;
    remainingCalls: number;
    planRevisions: number;
    codeCorrections: number;
    plannedTasks: number | null;
    elapsedSeconds: number | null;
    approvalWaitSeconds: number | null;
    nextRole: LocalRole | null;
    outstandingRole: LocalRole | null;
    outstandingCheck: CheckEvidence | null;
    nextAuthorization: string | null;
    reservation: Reservation | null;
    reasons: LocalStopReason[];
    newBlockers: readonly string[];
    unchanged: readonly string[];
    regressions: readonly string[];
    usage: ReturnType<typeof usageTotals>;
    price: null;
  }
>;
export type LocalLaunchBoundary = Readonly<{
  attemptId: string;
  budget: LocalBudgetSnapshot;
  admit(): Readonly<{
    kind: "admitted" | "denied";
    budget: LocalBudgetSnapshot;
  }>;
}>;
export type LocalLaunchResult =
  | Readonly<{ kind: "completed"; output: unknown; usage?: LocalUsage | null }>
  | Readonly<{ kind: "failed"; usage?: LocalUsage | null }>
  | Readonly<{ kind: "not-started" }>;

function nextAuthorization(reasons: readonly LocalStopReason[]) {
  if (
    reasons.includes("technical-uncertainty") ||
    reasons.includes("attempt-conflict")
  )
    return "Reconcile the reports, attempts and working tree before authorizing a new invocation.";
  if (
    reasons.includes("pre-launch-failure") ||
    reasons.includes("invalid-clock")
  )
    return "Resolve the pre-launch failure before authorizing a new invocation.";
  if (reasons.includes("owner-choice"))
    return "Resolve the outstanding owner decision before authorizing a new invocation.";
  if (reasons.includes("unchanged-finding"))
    return "Provide evidence addressing the outstanding obligation before authorizing a new invocation.";
  if (reasons.some((reason) => reason.endsWith("-limit")))
    return "Authorize revised limits and a new invocation.";
  if (reasons.includes("check-failure"))
    return "Resolve the required check failure before authorizing a new invocation.";
  return null;
}

export class LocalBudget {
  readonly #attempts: ReviewAttempt[] = [];
  readonly #settings: ResolvedLimits;
  readonly #nowMs: (() => number) | undefined;
  #startedAtMs: number | undefined;
  #lastMs: number | undefined;
  #clockInvalid = false;
  #approvalWaitSeconds: number | null = null;
  #plannedTasks: number | null = null;
  #planningStarts: number | null = null;
  #reservation: Reservation | null = null;
  #progress = emptyProgress;
  #check: CheckEvidence | null = null;
  #reasons: LocalStopReason[] = [];
  #outstandingRole: LocalRole | null = null;

  constructor(
    settings: ResolvedLimits,
    nowMs?: () => number,
    startedAtMs?: number,
  ) {
    this.#settings = settings;
    this.#nowMs = nowMs;
    this.#startedAtMs = startedAtMs;
    this.#lastMs = this.#startedAtMs;
  }

  get attempts() {
    return freeze([...this.#attempts]);
  }
  get latest() {
    return this.#attempts.at(-1)!;
  }
  get stopped() {
    return this.#reasons.length > 0;
  }

  #starts(role?: LocalRole) {
    return (
      this.#attempts.filter(
        (attempt) =>
          attempt.status !== "not-started" &&
          (role === undefined || attempt.role === role),
      ).length +
      Number(
        this.#reservation?.state === "started" &&
          (role === undefined || this.#reservation.role === role),
      )
    );
  }

  #maximumCalls() {
    const { limits } = this.#settings;
    const planning = this.#planningStarts ?? 1 + 2 * (1 + limits.planRevisions);
    const structural =
      planning +
      (this.#plannedTasks ?? maxLocalTasks) +
      1 +
      2 * limits.codeCorrections;
    return Math.min(limits.maxCalls ?? structural, structural);
  }

  observeElapsed() {
    if (!this.#nowMs || this.#clockInvalid) return null;
    try {
      const now = this.#nowMs();
      this.#startedAtMs ??= now;
      const elapsed = (now - this.#startedAtMs) / 1000;
      if (
        Number.isFinite(elapsed) &&
        elapsed >= 0 &&
        (this.#lastMs === undefined || now >= this.#lastMs)
      ) {
        this.#lastMs = now;
        return elapsed;
      }
    } catch {
      // A broken clock cannot establish admission before the deadline.
    }
    this.#clockInvalid = true;
    return null;
  }

  setReviewedTasks(tasks: number) {
    this.#plannedTasks = tasks;
    this.#planningStarts = this.#starts();
    this.#progress = emptyProgress;
  }

  approvalStarted() {
    return this.observeElapsed();
  }

  approvalEnded(started: number | null) {
    const ended = this.observeElapsed();
    this.#approvalWaitSeconds =
      started !== null && ended !== null ? ended - started : null;
  }

  checked(check: CheckEvidence) {
    this.#check = freeze({ ...check });
  }
  reviewed(facts: ReviewProgressFacts) {
    this.#progress = facts;
  }

  barriers(requiredStarts: number, phase?: ReviewPhase): LocalStopReason[] {
    const { limits } = this.#settings;
    const elapsed = this.observeElapsed();
    const reasons: LocalStopReason[] = [];
    if (
      limits.maxElapsedSeconds === 0 ||
      (elapsed !== null &&
        limits.maxElapsedSeconds !== null &&
        elapsed >= limits.maxElapsedSeconds)
    )
      reasons.push("elapsed-limit");
    else if (
      this.#clockInvalid ||
      (elapsed === null && limits.maxElapsedSeconds !== null)
    )
      reasons.push("invalid-clock");
    if (phase === "plan" && this.#starts("planner") - 1 >= limits.planRevisions)
      reasons.push("plan-limit");
    if (phase === "code" && this.#starts("corrector") >= limits.codeCorrections)
      reasons.push("code-limit");
    const limit = this.#maximumCalls();
    if (
      this.#starts() + requiredStarts > limit &&
      (!reasons.some(
        (reason) => reason === "plan-limit" || reason === "code-limit",
      ) ||
        (limits.maxCalls !== null &&
          this.#starts() + requiredStarts > limits.maxCalls))
    )
      reasons.push("call-limit");
    return reasons;
  }

  stop(
    reasons: readonly LocalStopReason[],
    outstandingRole: LocalRole | null = null,
  ) {
    this.#reasons = [...new Set([...this.#reasons, ...reasons])];
    this.#outstandingRole ??= outstandingRole;
  }

  requireStarts(count: number, role: LocalRole) {
    const reasons = this.barriers(count);
    if (reasons.length) this.stop(reasons, role);
    return !this.stopped;
  }

  get deadlineDenied() {
    return this.#reasons.length === 1 && this.#reasons[0] === "elapsed-limit";
  }

  roundStop(phase: ReviewPhase, ownerChoice: boolean, unchangedCheck = false) {
    const { unchanged, checkStalled } = this.#progress;
    const barriers = this.barriers(2, phase);
    const reasons: LocalStopReason[] = [];
    if (ownerChoice) reasons.push("owner-choice");
    if (unchanged.length || checkStalled || unchangedCheck)
      reasons.push("unchanged-finding");
    reasons.push(...barriers);
    return reasons;
  }

  reserve(role: LocalRole, attemptId: string): LocalLaunchBoundary | null {
    if (
      this.#reservation ||
      this.#attempts.some((attempt) => attempt.attemptId === attemptId)
    ) {
      this.stop(["attempt-conflict"], role);
      return null;
    }
    if (!this.requireStarts(1, role)) return null;
    this.#reservation = freeze({ attemptId, role, state: "provisional" });
    return freeze({
      attemptId,
      budget: this.snapshot(role),
      admit: () => this.#admit(attemptId),
    });
  }

  #admit(attemptId: string) {
    const reservation = this.#reservation;
    if (
      !reservation ||
      reservation.attemptId !== attemptId ||
      reservation.state !== "provisional"
    )
      return freeze({ kind: "denied", budget: this.snapshot() } as const);
    if (!this.requireStarts(1, reservation.role)) {
      this.#cancel(reservation);
      return freeze({ kind: "denied", budget: this.snapshot() } as const);
    }
    this.#reservation = freeze({ ...reservation, state: "started" });
    return freeze({ kind: "admitted", budget: this.snapshot() } as const);
  }

  #cancel({ attemptId, role }: Reservation) {
    this.#attempts.push(
      freeze({ attemptId, role, status: "not-started", usageKnown: null }),
    );
    this.#reservation = null;
  }

  settle(result?: LocalLaunchResult) {
    const reservation = this.#reservation;
    if (!reservation) return false;
    if (result?.kind === "not-started") {
      this.#cancel(reservation);
      this.stop(["pre-launch-failure", ...this.barriers(1)], reservation.role);
      return false;
    }
    // A thrown error or returned output without admission leaves execution uncertain.
    const completed =
      reservation.state === "started" && result?.kind === "completed";
    const usage = normalizeUsage(result?.usage);
    const { attemptId, role } = reservation;
    this.#attempts.push(
      freeze({
        attemptId,
        role,
        status: completed ? "completed" : "failed",
        usageKnown: usage.inputTokens !== null && usage.outputTokens !== null,
        usage,
      }),
    );
    this.#reservation = null;
    if (!completed)
      this.stop(["technical-uncertainty", ...this.barriers(1)], role);
    return completed;
  }

  snapshot(nextRole: LocalRole | null = null): LocalBudgetSnapshot {
    const starts = this.#starts();
    const maximumCalls = this.#maximumCalls();
    const { newBlockers, unchanged, regressions } = this.#progress;
    const reasons = [
      ...new Set<LocalStopReason>([
        ...this.#reasons,
        ...(this.stopped && newBlockers.length
          ? (["new-blocker"] as const)
          : []),
        ...(this.stopped &&
        (regressions.length || this.#progress.checkRegression)
          ? (["regression"] as const)
          : []),
        ...(this.stopped && this.#check?.passed === false
          ? (["check-failure"] as const)
          : []),
        ...(this.#attempts.some(({ usageKnown }) => usageKnown === false)
          ? (["missing-usage"] as const)
          : []),
      ]),
    ];
    return freeze({
      ...this.#settings,
      starts,
      maximumCalls,
      remainingCalls: maximumCalls - starts,
      planRevisions: Math.max(0, this.#starts("planner") - 1),
      codeCorrections: this.#starts("corrector"),
      plannedTasks: this.#plannedTasks,
      elapsedSeconds:
        this.#clockInvalid || this.#lastMs === undefined
          ? null
          : (this.#lastMs - this.#startedAtMs!) / 1000,
      approvalWaitSeconds: this.#approvalWaitSeconds,
      nextRole: this.stopped ? null : nextRole,
      outstandingRole: this.#outstandingRole,
      nextAuthorization: nextAuthorization(reasons),
      outstandingCheck: this.#check?.passed === false ? this.#check : null,
      reservation: this.#reservation,
      reasons,
      newBlockers,
      unchanged,
      regressions,
      usage: usageTotals(this.#attempts),
      price: null,
    });
  }
}

export function previewLocalBudget(
  input?: unknown,
): LocalBudgetSnapshot | null {
  const settings = resolveLocalLimits(input);
  if (!settings) return null;
  const budget = new LocalBudget(settings);
  if (settings.limits.maxElapsedSeconds === 0)
    budget.stop(["elapsed-limit"], "analyst");
  if (budget.snapshot().maximumCalls < 3)
    budget.stop(["call-limit"], "analyst");
  return budget.snapshot("analyst");
}
