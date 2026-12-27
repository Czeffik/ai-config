import { randomUUID } from "node:crypto";
import { addAbortListener } from "node:events";
import type { EffectSlot } from "../../domain/coordination/effects.js";
import { same } from "../../domain/coordination/identity.js";
import { sameTargetBranches } from "../../domain/conflicts/target.js";
import { usdAmount } from "../../domain/usage.js";
import { conflictRoleOutputSchema } from "../../interfaces/conflict-role/index.js";
import {
  roleThreadAvailable,
  type PreparedRole,
  type RoleAdmission,
  type RoleThread,
} from "../../interfaces/roles/index.js";
import {
  createLiveCodexAdapter,
  type CodexObservation,
  type CodexRoleRequest,
  type ThreadBinding,
} from "../codex/adapter.js";
import { requireRun, type Reader } from "../sqlite/ledger.js";
import type { UsageInventory } from "../sqlite/outbox.js";
import { requireCurrent } from "../sqlite/storage.js";
import { sealRoleHome } from "./composition-artifacts.js";
import { git, startEffect } from "./composition-git.js";
import {
  facts,
  recorded,
  write,
  type Context,
  type PricingObservation,
} from "./execution.js";
import { integrationCheckout } from "./store.js";

import {
  canQuoteStoppedThread,
  captureUsageThread,
  recordThreadBinding,
  verifiedStoppedUsage,
  type RuntimeStop,
} from "./usage-thread.js";

export type { RuntimeStop } from "./usage-thread.js";

function ordinaryThread(binding: ThreadBinding): RoleThread | null {
  const { outputMode, ...identity } = binding;
  if (!outputMode) return identity;
  if (
    outputMode.kind === "correction" ||
    outputMode.kind === "review-and-recheck"
  )
    return {
      ...identity,
      outputMode: {
        kind: outputMode.kind,
        correctionId: outputMode.correctionId,
      },
    };
  return null;
}

export function currentThreads(c: Context) {
  return c.store
    .read((tx) => tx.all<ThreadBinding>("codex-thread", [c.epoch.runId]))
    .flatMap((binding) => {
      const current = ordinaryThread(binding);
      return current ? [current] : [];
    });
}

export function codex(
  c: Context,
  prepared: {
    request: CodexRoleRequest;
    reservation: RoleAdmission["reservation"];
  },
  confirmThread: (binding: ThreadBinding) => boolean,
  started = false,
  refuseMovedTarget?: () => void,
) {
  const reservation = prepared.reservation;
  const a = prepared.request.assignment;
  const { sync, ordinaryChecks } = reservation.target;
  const ordinaryStage = ordinaryChecks?.target;
  function currentTarget() {
    const current = facts(c, !!sync || c.refreshTarget);
    if (
      current.head !== a.worktree.head ||
      current.active.profile.id !== a.profileId ||
      (sync && current.head !== sync.taskHead)
    )
      return false;
    if (sync && current.git.mainTip !== sync.mainTip) {
      refuseMovedTarget?.();
      return false;
    }
    if (!ordinaryStage) return true;
    const task = c.store.read((tx) =>
      integrationCheckout(tx, reservation.owner, ordinaryStage.taskRef),
    );
    return (
      !!task &&
      sameTargetBranches(
        ordinaryStage,
        git(c, reservation.owner).target.branches(task),
      )
    );
  }
  return createLiveCodexAdapter({
    conflictOutputSchema: conflictRoleOutputSchema,
    verifyBoundary: c.runtime.verifyBoundary,
    readScopedCredential: c.runtime.readScopedCredential,
    observeArtifactExit: c.runtime.observeArtifactExit,
    async claimReservedLaunch(request, intent) {
      if (!same(request, prepared.request) || !currentTarget()) return false;
      if (!started) {
        await startEffect(c, reservation);
        if ((refuseMovedTarget || ordinaryStage) && !currentTarget())
          return false;
      }
      return (
        write(c, (tx) => {
          requireRun(tx, a);
          requireCurrent(
            tx.get<EffectSlot>("effect", [reservation.id])?.state ===
              "executing",
          );
          tx.insert("codex-launch", [reservation.id], intent);
        }) === "recorded"
      );
    },
    async recordArtifactIdentity(artifacts) {
      const { identity, ...intent } = artifacts;
      return (
        write(c, (tx) => {
          requireRun(tx, a);
          tx.expect("codex-launch", [reservation.id], intent);
          requireCurrent(
            identity &&
              tx.get<EffectSlot>("effect", [reservation.id])?.state ===
                "executing",
          );
          tx.insert("codex-artifacts", [reservation.id], artifacts);
        }) === "recorded"
      );
    },
    async bindThread(binding) {
      if (!confirmThread(binding)) return false;
      return (
        write(c, (tx) => {
          requireRun(tx, a);
          requireExecutingReservation(tx, reservation);
          requireCurrent(tx.get("codex-artifacts", [reservation.id]));
          recordThreadBinding(tx, reservation, binding);
        }) === "recorded"
      );
    },
    async readArtifactDisposition(artifacts) {
      return c.store.read((tx) => {
        const run = requireRun(tx, a);
        const stop = tx.get<RuntimeStop>("runtime-stop", [reservation.id]);
        const slot = tx.get<EffectSlot>("effect", [reservation.id]);
        return run &&
          slot?.state === "observed" &&
          same(stop?.observation.artifacts, artifacts)
          ? { artifacts, disposition: "durably-recorded" as const }
          : null;
      });
    },
  });
}

export function startOrdinaryRole(
  c: Context,
  prepared: PreparedRole,
  signal: AbortSignal,
) {
  const { assignment } = prepared.request;
  const adapter = codex(c, prepared, (binding) => {
    const thread = ordinaryThread(binding);
    return !!thread && roleThreadAvailable(prepared, thread, currentThreads(c));
  });
  return c.telemetry.observe(
    "model",
    {
      runId: assignment.runId,
      attemptId: assignment.attemptId,
      assignmentId: assignment.id,
      category: assignment.scope.kind,
    },
    () => adapter.start(prepared.request, signal),
  );
}

function requireExecutingReservation(
  tx: Reader,
  reservation: RoleAdmission["reservation"],
) {
  const slot = tx.get<EffectSlot>("effect", [reservation.id]);
  requireCurrent(
    slot?.state === "executing" && same(slot.reservation, reservation),
  );
}

export async function recordRuntimeStop(
  c: Context,
  reservation: RoleAdmission["reservation"],
  sdk: CodexObservation,
) {
  if (sdk.exit !== "stopped" || !sdk.artifacts) return;
  await sealRoleHome(c, reservation, sdk);
  const a = reservation.target.assignment;
  recorded(
    write(c, (tx) => {
      requireRun(tx, a);
      requireExecutingReservation(tx, reservation);
      tx.expect("codex-artifacts", [reservation.id], sdk.artifacts);
      if (sdk.threadId) {
        const binding = tx.get<ThreadBinding>("codex-thread", [
          a.runId,
          reservation.id,
        ]);
        requireCurrent(
          binding?.threadId === sdk.threadId && binding.assignmentId === a.id,
        );
      }
      tx.insert("runtime-stop", [reservation.id], {
        reservation,
        observation: sdk,
        usageCapture: captureUsageThread(tx, reservation, sdk),
      } satisfies RuntimeStop);
    }),
    "verified process stop",
  );
}

function validatePrice(
  result: Awaited<ReturnType<NonNullable<Context["runtime"]["pricing"]>>>,
) {
  if (
    result !== null &&
    (!usdAmount.safeParse(result?.chargeUsd).success ||
      typeof result?.source !== "string" ||
      !result.source.trim())
  )
    throw new Error("Pricing observation is invalid");
  return result;
}

function exactRuntimeStop(
  tx: Reader,
  reservation: RoleAdmission["reservation"],
  sdk: CodexObservation,
) {
  const slot = tx.get<EffectSlot>("effect", [reservation.id]);
  const stop = tx.get<RuntimeStop>("runtime-stop", [reservation.id]);
  return stop &&
    same(slot?.reservation, reservation) &&
    same(stop.reservation, reservation) &&
    same(stop.observation, sdk)
    ? stop
    : null;
}

async function observedPrice(
  c: Context,
  reservation: RoleAdmission["reservation"],
  sdk: CodexObservation,
) {
  const price = c.runtime.pricing;
  const { threadId, startedAt } = sdk;
  if (
    !price ||
    sdk.exit !== "stopped" ||
    !threadId ||
    !startedAt ||
    sdk.threadIdentityVerified !== true
  )
    return null;

  const a = reservation.target.assignment;
  const observation: PricingObservation = {
    ...sdk,
    exit: sdk.exit,
    threadId,
    startedAt,
  };
  const signal = AbortSignal.any([c.signal, AbortSignal.timeout(1_000)]);
  return c.telemetry
    .observe(
      "usage-import",
      {
        runId: a.runId,
        attemptId: a.attemptId,
        assignmentId: a.id,
        category: a.scope.kind,
      },
      async () => {
        signal.throwIfAborted();
        let cancellation: ReturnType<typeof addAbortListener> | undefined;
        const stopped = new Promise<never>((_resolve, reject) => {
          cancellation = addAbortListener(signal, () => reject(signal.reason));
        });
        let result;
        try {
          result = await Promise.race([
            stopped,
            Promise.resolve().then(() => {
              const bound = c.store.inspect((tx) => {
                const stop = exactRuntimeStop(tx, reservation, sdk);
                return stop && canQuoteStoppedThread(tx, stop);
              });
              return bound ? price(observation, signal) : null;
            }),
          ]);
        } finally {
          cancellation?.[Symbol.dispose]();
        }
        return validatePrice(result);
      },
    )
    .catch(() => null);
}

export async function inventory(
  c: Context,
  reservation: RoleAdmission["reservation"],
  sdk: CodexObservation,
): Promise<UsageInventory | null> {
  if (sdk.exit !== "stopped") return null;
  const a = reservation.target.assignment;
  const receiptId = randomUUID();
  const segmentId = `segment:${a.sessionId}`;
  const usage = c.store.inspect((tx) => {
    const stop = exactRuntimeStop(tx, reservation, sdk);
    return stop ? verifiedStoppedUsage(tx, stop) : null;
  });
  const pricing = await observedPrice(c, reservation, sdk);
  const observed = usage !== null || pricing !== null;
  return {
    id: `usage:${a.attemptId}`,
    assignment: a,
    phase: "closed",
    segments: [
      {
        id: segmentId,
        sessionId: a.sessionId,
        evidenceId: receiptId,
        state: observed ? "observed" : "unavailable",
      },
    ],
    observations: observed
      ? [
          {
            identity: {
              runId: a.runId,
              approvedRef: a.planRef,
              scope: a.scope.kind === "card" ? "card" : "stage",
              scopeId:
                a.scope.kind === "card"
                  ? a.scope.cardId
                  : a.scope.kind === "sync"
                    ? a.scope.previewId
                    : "stage",
              role: a.role,
              assignmentId: a.id,
              attemptId: a.attemptId,
              segmentId,
            },
            receiptId,
            mode: "cumulative",
            epoch: a.sessionId,
            sequence: 0,
            input: usage?.inputTokens ?? null,
            cachedInput: usage?.cachedInputTokens ?? null,
            output: usage?.outputTokens ?? null,
            reasoning: usage?.reasoningOutputTokens ?? null,
            context: null,
            chargeUsd: pricing?.chargeUsd ?? null,
          },
        ]
      : [],
  };
}
