import { CliError } from "../../interfaces/cli/cli.js";
import { observeRoleCompletionPort } from "../observability/ports.js";
import type {
  CodexRoleRequest,
  ThreadBinding,
  CodexObservation,
} from "../codex/adapter.js";
import { conflictRoleOutputSchema } from "../../interfaces/conflict-role/index.js";
import {
  correctionReservation,
  earlierCorrections,
  type CorrectionReservation,
} from "../../domain/delivery/correction-binding.js";
import type { MachineReceipt } from "../../domain/evidence.js";
import type { OrdinaryCheckRecord } from "../../domain/coordination/ordinary-checks.js";
import { recordedOutput } from "../sqlite/role-output.js";
import { readSubject } from "../../domain/delivery/subject.js";
import { sameTargetBranches } from "../../domain/conflicts/target.js";
import { integrationCheckout } from "./store.js";
import {
  ordinaryCheckKey,
  ordinaryCheckProof,
} from "../../domain/coordination/ordinary-checks.js";
import {
  reserveOrdinaryReview,
  recordOrdinaryReview,
} from "../../domain/coordination/ordinary-delivery.js";
import type { ReviewEvidence } from "../../domain/operations.js";
import { randomUUID } from "node:crypto";
import { addAbortListener } from "node:events";
import { usdAmount } from "../../domain/usage.js";
import type { EffectSlot } from "../../domain/coordination/effects.js";
import { same, sameOwner } from "../../domain/coordination/identity.js";
import type {
  ModelAssignment,
  Worktree,
} from "../../domain/coordination/identity.js";
import { reserveAuthorized } from "../../domain/delivery/authorization.js";
import {
  decideRoleLaunch,
  recordRoleCompletion,
} from "../../domain/coordination/roles.js";
import type { RoleCompletionIntent } from "../../domain/coordination/roles.js";
import { pathsWithinScope } from "../../domain/coordination/worktrees.js";
import { recoverBlockedClaim } from "../../domain/delivery/blocker-recovery.js";
import {
  mapRoleResult,
  prepareRoleRequest,
  roleThreadAvailable,
} from "../../interfaces/roles/index.js";
import type {
  RoleAdmission,
  RoleThread,
} from "../../interfaces/roles/index.js";
import {
  applyFiles,
  changed,
  inScope,
  requireFiles,
  scan,
} from "../git/files.js";
import { filesAt, treeOf } from "../git/objects.js";
import type { Candidate } from "../git/index.js";
import type { PrivateView } from "../git/private-view.js";
import { createLiveCodexAdapter } from "../codex/adapter.js";
import { digest, requireRun } from "../sqlite/ledger.js";
import { requireCurrent } from "../sqlite/storage.js";
import type { UsageInventory } from "../sqlite/outbox.js";
import type { RoleApproval } from "../sqlite/attempts.js";
import { assembleRoleGuidance } from "./composition-role-context.js";
import {
  readCardRoleContext,
  readStageReviewContext,
} from "./composition-stage-context.js";
import type { Context, PricingObservation } from "./execution.js";
import {
  advanced,
  recorded,
  blocked,
  facts,
  subscribed,
  candidatePending,
  pendingEffects,
  write,
} from "./execution.js";
import {
  git,
  worktree,
  startEffect,
  integration,
  worker,
} from "./composition-git.js";

import {
  allocateRoleView,
  refuseRoleView,
  retireRoleArtifacts,
  sealRoleHome,
  sealRoleView,
} from "./composition-artifacts.js";

type OrdinaryRoleApproval = Extract<
  RoleApproval,
  { kind: "delivery" | "correction" | "ordinary-review" }
>;

export type RuntimeStop = Readonly<{
  reservation: RoleAdmission["reservation"];
  observation: CodexObservation;
}>;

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

function currentThreads(c: Context) {
  return c.store
    .read((tx) => tx.all<ThreadBinding>("codex-thread", [c.epoch.runId]))
    .flatMap((binding) => {
      const current = ordinaryThread(binding);
      return current ? [current] : [];
    });
}

export function readAssignment(c: Context, attemptId: string) {
  return c.store.read((tx) =>
    tx.get<ModelAssignment>("model-assignment", [attemptId]),
  );
}

function workerProjection(
  repository: ReturnType<typeof git>,
  a: ModelAssignment,
  view: PrivateView,
) {
  const session = repository.session();
  const base = treeOf(session, a.input);
  const scope = new Set<string>();
  for (const pattern of a.files) {
    if (!pattern.includes("*")) scope.add(pattern);
    else if (pattern.endsWith("/**") && !pattern.slice(0, -3).includes("*"))
      scope.add(pattern.slice(0, -2));
  }
  for (const file of filesAt(session, base).keys())
    if (pathsWithinScope(a.files, [file]) && !inScope(file, [...scope]))
      scope.add(file);
  if (!scope.size)
    throw new CliError(
      "preflight",
      "The approved scope has no materializable paths.",
    );
  return repository.adapter.project(a.worktree, [...scope].sort(), view);
}

export function reviewChange(
  repository: ReturnType<typeof git>,
  a: ModelAssignment,
  baseline: string,
) {
  const session = repository.session();
  const head = a.reviewSubject!.head;
  const base = a.scope.kind === "stage" ? baseline : head;
  const baseTree = treeOf(session, base);
  const tree = a.input;
  const paths = changed(filesAt(session, baseTree), filesAt(session, tree));
  const diff = session
    .operate(["diff", "--no-ext-diff", "--no-textconv", base, tree, "--"])
    .bytes.toString("utf8");
  return { head, tree, base, paths, diff };
}

function launchFacts(
  c: Context,
  a: ModelAssignment,
  approval: OrdinaryRoleApproval,
  f: ReturnType<typeof facts>,
): RoleAdmission["facts"] {
  const ordinaryRun = c.ports.ordinary.port.ordinaryRun(f.owner);
  return {
    approval,
    assignment: readAssignment(c, a.attemptId)!,
    registered: c.store.read((tx) =>
      tx.get<Worktree>("worktree", [a.worktree.id]),
    )!,
    stateVersion: f.run.version,
    effectSlot: c.ports.effects.active([a.runId, "model", a.attemptId]),
    planReviewId: f.active.review!.receiptId,
    approvalProofId: f.active.approval!.proofId,
    ...(ordinaryRun
      ? {
          ordinaryCheck: {
            run: ordinaryRun,
            gate: c.ports.ordinary.port.ordinaryCheckGate(
              ordinaryCheckKey(ordinaryRun.subject),
            ),
          },
        }
      : {}),
  };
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
          requireCurrent(
            tx.get<EffectSlot>("effect", [reservation.id])?.state ===
              "executing" && tx.get("codex-artifacts", [reservation.id]),
          );
          tx.insert("codex-thread-id", [binding.threadId], reservation.id);
          tx.insert("codex-thread", [a.runId, reservation.id], binding);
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
      requireCurrent(
        tx.get<EffectSlot>("effect", [reservation.id])?.state === "executing",
      );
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
      } satisfies RuntimeStop);
    }),
    "verified process stop",
  );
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
  const bound = c.store.read((tx) => {
    const binding = tx.get<ThreadBinding>("codex-thread", [
      a.runId,
      reservation.id,
    ]);
    return (
      binding?.threadId === threadId &&
      binding.reservationId === reservation.id &&
      binding.runId === a.runId &&
      binding.planRef === a.planRef &&
      binding.assignmentId === a.id &&
      binding.attemptId === a.attemptId &&
      binding.sessionId === a.sessionId &&
      binding.role === a.role &&
      tx.get<string>("codex-thread-id", [threadId]) === reservation.id
    );
  });
  if (!bound) return null;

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
            Promise.resolve().then(() => price(observation, signal)),
          ]);
        } finally {
          cancellation?.[Symbol.dispose]();
        }
        if (
          result !== null &&
          (!usdAmount.safeParse(result?.chargeUsd).success ||
            typeof result?.source !== "string" ||
            !result.source.trim())
        )
          throw new Error("Pricing observation is invalid");
        return result;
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
  const { usage } = sdk;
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

async function recordBlocker(
  c: Context,
  a: ModelAssignment,
  question: Extract<
    RoleCompletionIntent["evidence"]["observation"]["result"],
    { kind: "blocker" }
  >["question"],
) {
  if (a.scope.kind !== "card") blocked("question-subject-unverified");
  const w =
    a.role === "reviewer" && a.reviewSubject?.workerAttemptId
      ? readAssignment(c, a.reviewSubject.workerAttemptId)?.worktree
      : a.worktree;
  if (!w) blocked("question-claim-unverified");
  const claim = {
    id: w.claimId,
    generation: w.generation,
    attemptId: w.attemptId,
    cardId: a.scope.cardId,
    path: w.path,
    head: w.head,
  };
  const f = facts(c);
  const marker = c.store.read((tx) => ({
    released: tx.get("released-claim", [claim.id]),
    question: tx.get("execution-question", [
      ...f.scope,
      question.id,
      question.generation,
    ]),
  }));
  if (marker.released) return;
  const result = await recoverBlockedClaim(
    {
      ...f.command,
      claim,
      observedClaim: claim,
      role: a.role,
      workerStatus: "verified-stopped",
      question: {
        ...question,
        affectedIds: [...new Set([a.scope.cardId, ...question.affectedIds])],
      },
      marker: {
        claimId: claim.id,
        claimGeneration: claim.generation,
        attemptId: a.attemptId,
        questionId: question.id,
        questionGeneration: question.generation,
      },
      questionRecorded: marker.question !== null,
      eventId: randomUUID(),
    },
    c.ports.questions.recover,
  );
  if (result.kind !== "recovered" && result.kind !== "paused")
    blocked("question-unverified");
  if (result.kind === "paused" && result.reason !== "owner-replan-required")
    blocked(result.reason);
  process.stderr.write(
    `Question ${question.id} (generation ${question.generation}): ${question.text}\nConsequence: ${question.consequence}\nRecommendation: ${question.recommendation}\nAffected cards: ${question.affectedIds.join(", ")}\n`,
  );
}

export async function restoreBlockedQuestions(c: Context) {
  const f = facts(c);
  const roles = c.store
    .read((tx) => tx.all<RoleCompletionIntent>("role-result", [f.owner.runId]))
    .filter(
      (role) =>
        sameOwner(role.evidence.observation.assignment, f.owner) &&
        role.state === "blocked" &&
        role.effect === "observed",
    );
  for (const role of roles) {
    const { assignment, result, exit } = role.evidence.observation;
    if (exit === "stopped" && result.kind === "blocker")
      await recordBlocker(c, assignment, result.question);
  }
}

async function settleRole(
  c: Context,
  prepared: Extract<
    ReturnType<typeof prepareRoleRequest>,
    { kind: "prepared" }
  >,
  sdk: CodexObservation,
  candidate: Candidate | null,
) {
  const assignment = prepared.request.assignment;
  const { reservation } = prepared;
  const slot = c.ports.effects.effect(reservation.id);
  if (slot?.state !== "executing") blocked("model-effect-not-executing");
  const f = c.run();
  const observationId = randomUUID();
  const command = {
    assignment,
    expectedVersion: f.version,
    reservationId: reservation.id,
    transitionId: randomUUID(),
    eventId: randomUUID(),
    observationId,
  };
  const previous = c.ports.roles.result(assignment, assignment.attemptId);
  const mapped = mapRoleResult(prepared, {
    command,
    facts: {
      role: { reservation, state: "executing" },
      version: f.version,
      previous,
    },
    sdk,
    binding:
      currentThreads(c).find((b) => b.reservationId === reservation.id) ?? null,
    priorThreads: prepared.priorThreads,
    ...(c.ports.effects.facts(reservation.id)?.ordinaryCheck
      ? { ordinaryCheck: c.ports.effects.facts(reservation.id)!.ordinaryCheck! }
      : {}),
    ...(candidate
      ? {
          candidate: {
            observationId,
            reservationId: reservation.id,
            assignmentId: assignment.id,
            base: assignment.input,
            tree: candidate.tree,
            changedPaths: candidate.changes,
          },
        }
      : {}),
  });
  const usage = await inventory(c, reservation, sdk);
  const observation =
    mapped.kind === "eligible"
      ? mapped.intent.evidence.observation
      : "observation" in mapped
        ? mapped.observation
        : sdk.exit === "stopped"
          ? {
              assignment,
              reservationId: reservation.id,
              observationId,
              observed: sdk.observed,
              exit: "stopped" as const,
              result: {
                kind: "failed" as const,
                reason:
                  "reason" in mapped ? mapped.reason : "role-result-unverified",
              },
            }
          : null;
  if (!observation) blocked("stopped-role-unverified");
  const output = "output" in mapped ? mapped.output : undefined;
  recorded(
    c.ports.roles.observe(
      observation,
      output as Parameters<Context["ports"]["roles"]["observe"]>[1],
    ),
    "role output",
  );
  if (c.ports.roles.rejectedStructuredOutput(reservation.id)) {
    if (usage)
      recorded(c.ports.roles.recordUsage(usage), "rejected role usage");
    return { kind: "wait", reason: "role-output-rejected" };
  }
  const settlement = c.ports.roles.completionFacts(command);
  if (!settlement) blocked("role-completion-unverified");
  if (candidate && observation.result.kind === "candidate")
    recorded(
      write(c, (tx) => {
        requireRun(tx, assignment, f.version);
        tx.expect("role-observation", [observationId], observation);
        tx.insert(
          "delivery-candidate",
          [assignment.runId, assignment.planRef, assignment.attemptId],
          candidate,
        );
      }),
      "stopped private candidate",
    );
  const completed = await recordRoleCompletion(
    command,
    settlement,
    observeRoleCompletionPort(
      c.telemetry,
      c.ports.roles.completionPort(sdk.exit === "stopped" ? usage : null),
    ),
  );
  if (completed.kind !== "recorded") blocked("role-completion-conflict");
  if (observation.result.kind === "blocker")
    await recordBlocker(c, assignment, observation.result.question);
  if (
    observation.result.kind === "failed" ||
    observation.result.kind === "cancelled" ||
    observation.result.kind === "uncertain"
  )
    return { kind: "wait", reason: observation.result.reason };
  return advanced;
}

async function runRole(
  c: Context,
  a: ModelAssignment,
  approval: OrdinaryRoleApproval,
  repository: ReturnType<typeof git>,
  signal: AbortSignal,
  correction?: RoleAdmission["correction"],
) {
  recorded(c.ports.roles.bindAssignment(a), "role assignment");
  const f = facts(c);
  const cardId = a.scope.kind === "card" ? a.scope.cardId : null;
  const scope = f.active.plan.cards.flatMap(({ id, allowedFiles }) =>
    cardId === null || cardId === id ? allowedFiles : [],
  );
  const rules = assembleRoleGuidance(
    repository.session(),
    f.active.head,
    scope,
    "Use only the approved task context and exact projection. Return the requested structured result.",
  );
  const authority = launchFacts(c, a, approval, f);
  const launch = {
    assignment: a,
    expectedVersion: f.run.version,
    reservationId: randomUUID(),
    observedHead: f.head,
    environment: {
      assignmentId: a.id,
      worktree: a.worktree,
      settings: a.requested,
      input: a.input,
      mode: "isolated" as const,
      gitWrite: false,
      stateWrite: false,
      restricted: true,
    },
  };
  const decision = decideRoleLaunch(launch, authority);
  if (decision.kind !== "eligible") blocked(decision.reason);
  const view = allocateRoleView(
    c,
    decision.reservation,
    a.role === "reviewer" ? "candidate" : "projection",
  );
  const worker =
    a.role !== "reviewer" ? workerProjection(repository, a, view) : null;
  const directory = worker
    ? worker.path
    : repository.adapter.materialize(a.input, view);
  if (worker && approval.kind === "correction") {
    const prior =
      c.store.read((tx) =>
        tx.get<string>("correction-base-tree", [a.attemptId]),
      ) ?? approval.intent.candidate;
    const files = new Map(
      [...filesAt(repository.session(), prior)].filter(([path]) =>
        inScope(path, worker.scope),
      ),
    );
    applyFiles(worker.path, scan(worker.path).files, files);
  }
  sealRoleView(c, decision.reservation);
  const cardContext =
    a.scope.kind === "card"
      ? readCardRoleContext(c.store, f.owner, f.run.version, c.operator)
      : null;
  const prepared = prepareRoleRequest({
    launch,
    facts: authority,
    reservation: decision.reservation,
    projection: { directory, object: a.input, access: a.worktree.access },
    rules,
    priorThreads: currentThreads(c),
    maxPromptBytes: 512 * 1024,
    ...(a.role === "reviewer"
      ? { change: reviewChange(repository, a, f.active.head) }
      : {}),
    ...(cardContext ? { cardContext } : {}),
    ...(a.scope.kind === "stage"
      ? {
          stageContext: readStageReviewContext(
            c.store,
            f.owner,
            f.run.version,
            c.operator,
          ),
        }
      : {}),
    ...(correction ? { correction } : {}),
  });
  if (prepared.kind !== "prepared") {
    await refuseRoleView(c, decision.reservation);
    blocked(prepared.reason);
  }
  recorded(c.ports.roles.reserveLaunch(launch), "model launch reservation");
  const adapter = codex(c, prepared, (binding) => {
    const thread = ordinaryThread(binding);
    return !!thread && roleThreadAvailable(prepared, thread, currentThreads(c));
  });
  const sdk = await c.telemetry.observe(
    "model",
    {
      runId: a.runId,
      attemptId: a.attemptId,
      assignmentId: a.id,
      category: a.scope.kind,
    },
    () => adapter.start(prepared.request, signal),
  );
  if (sdk.exit === "not-started") {
    await refuseRoleView(c, decision.reservation, sdk);
    blocked("model-start-refused");
  }
  await recordRuntimeStop(c, decision.reservation, sdk);
  let candidate: Candidate | null = null;
  if (worker && sdk.exit === "stopped" && sdk.kind === "completed") {
    const base = new Map(
      [...filesAt(repository.session(), worker.baseTree)].filter(([path]) =>
        inScope(path, worker.scope),
      ),
    );
    const paths = changed(base, scan(worker.path).files);
    if (paths.length && pathsWithinScope(a.files, paths)) {
      candidate = repository.adapter.collect(worker, paths);
      const files = new Map(
        [...filesAt(repository.session(), candidate.tree)].filter(([path]) =>
          inScope(path, worker.scope),
        ),
      );
      sealRoleView(c, decision.reservation, () =>
        requireFiles(worker.path, files, false),
      );
    }
  }
  const outcome = await settleRole(c, prepared, sdk, candidate);
  await retireRoleArtifacts(c, decision.reservation);
  if (
    sdk.exit === "stopped" &&
    a.role === "reviewer" &&
    outcome.kind === "advanced"
  ) {
    const completion = c.ports.roles.result(a, a.attemptId);
    if (completion?.evidence.observation.result.kind === "review") {
      if (!(await subscribed(c, "review", completion, signal)))
        return { kind: "wait", reason: "review-subscriber-pending" };
      if (completion.state === "paused")
        return { kind: "wait", reason: "owner-review" };
      await settleReview(c, a, outcome);
    }
  }
  return outcome;
}

export async function assign(c: Context, cardId: string, signal: AbortSignal) {
  const f = facts(c);
  if (f.baseline.kind === "unresolved")
    return { kind: "wait", reason: "baseline-approval-required" };
  const repository = git(c, f.owner);
  await integration(c, f, repository);
  const attemptId = randomUUID();
  const phase = f.scopeSchedule?.phase;
  const step = c.ports.reservations.step?.(
    f.owner.runId,
    f.owner.planRef,
    "implementer",
    "card",
    cardId,
  ) as { generation: number; previousAttemptId: string | null } | null;
  if (!step || (phase !== "implementing" && phase !== "fixing"))
    blocked("current-step-unavailable");
  const reserved = await reserveAuthorized(
    {
      ...f.command,
      phase,
      started: f.run.sessionsStarted,
      spentUsd: f.run.spentUsd,
      attemptId,
      stepGeneration: step.generation,
      previousAttemptId: step.previousAttemptId,
      cardId,
      uncertain: false,
      baseline: f.baseline,
      workerEffects: f.scopeSchedule!.workerEffects,
      blockedCards: f.scopeSchedule!.blockedCards,
      activeCards: f.scopeSchedule!.workerEffects.map(({ cardId }) => cardId),
    },
    c.ports.reservations,
  );
  if (reserved.kind !== "reserved")
    return {
      kind: "wait",
      reason: "reason" in reserved ? reserved.reason : reserved.kind,
    };
  const approval = c.store.read((tx) =>
    tx.get<OrdinaryRoleApproval>("role-approval", [attemptId]),
  );
  if (approval?.kind !== "delivery")
    blocked("assignment-authority-unavailable");
  const w = await worker(
    c,
    facts(c),
    repository,
    attemptId,
    step.generation,
    cardId,
  );
  const a: ModelAssignment = {
    ...f.owner,
    id: randomUUID(),
    attemptId,
    sessionId: randomUUID(),
    actor: `implementer:${attemptId}`,
    role: "implementer",
    generation: step.generation,
    profileId: f.active.profile.id,
    requested: f.active.profile.roles.implementer,
    scope: { kind: "card", cardId },
    files: f.active.profile.cards.find(({ id }) => id === cardId)!.allowedFiles,
    worktree: w,
    input: f.head,
    reviewId: null,
    toolPolicy: "restricted-v1",
  };
  return runRole(c, a, approval, repository, signal);
}

export function checked(c: Context, f: ReturnType<typeof facts>) {
  const proof = ordinaryCheckProof(
    f.owner,
    f.run.version,
    digest,
    c.ports.ordinary.port,
  );
  const subject = readSubject(
    c.ports.ordinary.port,
    f.owner.runId,
    f.owner.planRef,
    f.run.phase === "checked" ? "checked" : "reviewed",
  );
  if (!proof || !subject) blocked("current-check-receipts-unverified");
  return {
    subject,
    checkBindings: proof.proof.records.map(({ attempt, execution }) => ({
      recipeId: attempt.recipe.recipeId,
      receiptId: execution.receipt.id,
    })),
    checkReceipts: subject.checkReceipts,
    attempts: Object.fromEntries(
      proof.proof.records.map(({ attempt }) => [
        attempt.recipe.recipeId,
        attempt.id,
      ]),
    ),
    workerEffects: f.scopeSchedule?.workerEffects ?? [],
  };
}

export async function reviewCandidate(c: Context, signal: AbortSignal) {
  const f = facts(c);
  const repository = git(c, f.owner);
  const { subject, ...evidence } = checked(c, f);
  if (subject.reviewAttemptId) {
    const previous = c.ports.roles.result(f.owner, subject.reviewAttemptId);
    if (!previous || previous.evidence.observation.exit !== "stopped")
      return { kind: "wait", reason: "review-attempt-requires-inspection" };
    if (!(await subscribed(c, "review", previous, signal)))
      return { kind: "wait", reason: "review-subscriber-pending" };
    await settleReview(c, previous.evidence.observation.assignment, advanced);
    return advanced;
  }
  const scope = subject.cardId
    ? { kind: "card" as const, cardId: subject.cardId }
    : { kind: "stage" as const };
  const attemptId = randomUUID();
  const assignmentId = randomUUID();
  const reviewer = `reviewer:${attemptId}`;
  if (subject.cardId) {
    const candidate = candidatePending(c, f);
    if (!candidate || candidate.tree !== subject.candidate)
      blocked("review-candidate-unverified");
    repository.adapter.observeCandidate(candidate);
  } else {
    const task = await integration(c, f, repository);
    if (repository.adapter.observeTask(task).tree !== subject.candidate)
      blocked("review-stage-unverified");
    const target = c.ports.ordinary.port.ordinaryRun(f.owner)?.target;
    if (
      target &&
      !sameTargetBranches(target.branches, repository.target.branches(task))
    )
      return { kind: "wait", reason: "sync-target-moved-again" };
  }
  const step = c.ports.ordinary.port.step?.(
    f.owner.runId,
    c.ref,
    "reviewer",
    scope.kind,
    subject.cardId,
  ) as { generation: number; previousAttemptId: string | null } | null;
  if (!step) blocked("review-generation-unverified");
  const result = await reserveOrdinaryReview(
    {
      ...f.command,
      ...evidence,
      phase: "checked",
      scope,
      candidate: subject.candidate,
      candidateRef: subject.ref,
      observedRef: subject.ref,
      observedTree: subject.candidate,
      worker: subject.worker,
      workerAttemptId: subject.workerAttemptId,
      reviewer,
      assignmentId,
      attemptId,
      stepGeneration: step.generation,
      previousAttemptId: step.previousAttemptId,
      eventId: randomUUID(),
      workerExited: true,
      started: f.run.sessionsStarted,
      spentUsd: f.run.spentUsd,
      uncertain: false,
    },
    digest,
    c.ports.ordinary.port,
  );
  if (result.kind !== "reserved")
    return {
      kind: "wait",
      reason: "reason" in result ? result.reason : "review-unavailable",
    };
  const approval = c.store.read((tx) =>
    tx.get<OrdinaryRoleApproval>("role-approval", [attemptId]),
  );
  if (approval?.kind !== "ordinary-review")
    blocked("review-reservation-unverified");
  const allocated = worktree(
    f.owner,
    repository.worktreeRoot,
    attemptId,
    f.head,
    step.generation,
  );
  const w = { ...allocated, access: "read" as const };
  recorded(
    write(c, (tx) => {
      requireRun(tx, f.owner);
      tx.expect("role-approval", [attemptId], approval);
      tx.insert("worktree", [w.id], w);
    }),
    "review-only view registration",
  );
  const a: ModelAssignment = {
    ...f.owner,
    id: assignmentId,
    attemptId,
    sessionId: randomUUID(),
    actor: reviewer,
    role: "reviewer",
    generation: step.generation,
    profileId: f.active.profile.id,
    requested: f.active.profile.roles.reviewer,
    scope,
    files: [],
    worktree: w,
    input: subject.candidate,
    reviewId: randomUUID(),
    reviewSubject: {
      worker: subject.worker,
      ref: subject.ref,
      head: subject.head,
      claimId: approval.intent.reservation?.claimId ?? null,
      generation: approval.intent.reservation?.generation ?? null,
      workerAttemptId: subject.workerAttemptId,
    },
    toolPolicy: "restricted-v1",
  };
  const correction = subject.correctionAttemptId
    ? correctionBasis(c, subject.correctionAttemptId, true)
    : undefined;
  return runRole(c, a, approval, repository, signal, correction);
}

async function settleReview(
  c: Context,
  a: ModelAssignment,
  outcome: { kind: string },
) {
  if (outcome.kind !== "advanced") return;
  const completion = c.ports.roles.result(a, a.attemptId);
  const observed = completion?.evidence.observation;
  if (observed?.result.kind !== "review") return;
  const review = c.ports.roles.reviewFacts(observed.observationId);
  if (!review) blocked("review-thread-unverified");
  const f = facts(c);
  if (!c.ports.ordinary.reviewResult(a.attemptId)) {
    const result = await recordOrdinaryReview(
      {
        state: f.run.state,
        digest,
        planRef: c.ref,
        operator: c.operator,
        expectedVersion: f.run.version,
        authority: f.authority,
        phase: "checked",
        kind: "review",
        attemptId: a.attemptId,
        eventId: randomUUID(),
        submission: observed.result.submission,
      },
      digest,
      review,
      c.ports.ordinary.port,
    );
    if (result.kind === "rejected") blocked(result.reason);
  }
  const original = a.reviewSubject?.workerAttemptId;
  const slot = original
    ? c.ports.ordinary.port.correctionReservation?.(original)
    : null;
  const parsed = correctionReservation.safeParse(slot);
  if (parsed.success && parsed.data.recheckId) {
    const workerResult = c.ports.roles.result(a, parsed.data.attemptId);
    if (!workerResult) blocked("corrective-worker-observation-unavailable");
    recorded(
      c.ports.ordinary.recordCorrectionRecheck({
        owner: f.owner,
        expectedVersion: c.run().version,
        correctionAttemptId: parsed.data.attemptId,
        workerObservationId: workerResult.evidence.observation.observationId,
        reviewerAttemptId: a.attemptId,
        reviewerObservationId: observed.observationId,
      }),
      "independent finding recheck",
    );
  }
}

function correctionBasis(
  c: Context,
  attemptId: string,
  review: boolean,
): NonNullable<RoleAdmission["correction"]> {
  const f = facts(c);
  const basis = c.store.read((tx) => {
    const reservation = tx.get<CorrectionReservation>(
      "correction-reservation",
      [attemptId],
    );
    if (
      !reservation ||
      reservation.runId !== f.owner.runId ||
      reservation.planRef !== c.ref
    )
      return null;
    const starts =
      tx.get<readonly string[]>("correction-start", [
        ...f.scope,
        reservation.cardId,
      ]) ?? [];
    const earlier = starts
      .filter((id) => id !== attemptId)
      .map((id) =>
        tx.get<CorrectionReservation>("correction-reservation", [id]),
      );
    const sourceReviews = [...earlier, reservation].flatMap((slot) => {
      const row =
        slot &&
        tx.get<{ evidence: ReviewEvidence }>("blocking-review", [
          slot.sourceReceiptId,
        ]);
      return row ? [row.evidence] : [];
    });
    const previousChecks = tx
      .all<OrdinaryCheckRecord>("ordinary-check")
      .filter(
        ({ attempt }) =>
          sameOwner(attempt.subject.owner, f.owner) &&
          attempt.subject.origin?.cardId === reservation.cardId &&
          attempt.subject.tree === reservation.originalTree,
      );
    const observation = review
      ? c.ports.roles.result(f.owner, attemptId)?.evidence.observation
      : null;
    let worker;
    if (observation?.result.kind === "candidate") {
      const output = recordedOutput(tx, observation);
      const stop = tx.get<RuntimeStop>("runtime-stop", [
        observation.reservationId,
      ]);
      const wire =
        stop?.observation.kind === "completed" ? stop.observation.output : null;
      const correction = output ?? wire;
      if (correction?.kind === "correction")
        worker = {
          attemptId,
          observationId: observation.observationId,
          worker: observation.assignment.actor,
          tree: observation.result.tree,
          output: correction,
        };
    }
    return {
      reservation,
      earlier,
      sourceReviews,
      previousChecks,
      ...(worker ? { worker } : {}),
    };
  });
  if (!basis) blocked("correction-context-unverified");
  return basis;
}

export function correctionProof(c: Context, attemptId: string) {
  const basis = correctionBasis(c, attemptId, true);
  const slot = correctionReservation.parse(basis.reservation);
  const common = {
    correctionAttemptId: attemptId,
    originalTree: slot.originalTree,
    previousCheckIds: basis.previousChecks.map(
      ({ execution }) => execution.receipt.id,
    ),
  };
  if (!slot.sourceFindingIds.length)
    return {
      ...common,
      kind: "check",
      ...(slot.recheckId ? { recheckReceiptId: slot.recheckId } : {}),
    };
  if (!slot.recheckId) blocked("correction-recheck-unverified");
  return {
    ...common,
    kind: "review",
    originalReviewId: slot.sourceReceiptId,
    requiredFindingIds: slot.requiredFindingIds,
    recheckReceiptId: slot.recheckId,
  };
}

export async function fix(c: Context, cardId: string, signal: AbortSignal) {
  const f = facts(c);
  const repository = git(c, f.owner);
  const attemptId = randomUUID();
  const step = c.ports.ordinary.port.step?.(
    f.owner.runId,
    c.ref,
    "correction",
    "card",
    cardId,
  ) as { generation: number; previousAttemptId: string | null } | null;
  const trigger = c.ports.ordinary.port.currentCorrection?.(
    f.owner.runId,
    c.ref,
    cardId,
  ) as { evidence: ReviewEvidence | MachineReceipt } | null;
  if (!step || !trigger) blocked("correction-trigger-unverified");
  const source = trigger.evidence;
  const isReview = "findings" in source;
  const starts = c.ports.ordinary.port.correctionStarts?.(
    f.owner.runId,
    c.ref,
    cardId,
  ) as { attempts: readonly string[] } | null;
  const history =
    starts &&
    earlierCorrections(
      c.ports.ordinary.port,
      { runId: f.owner.runId, planRef: c.ref, cardId },
      starts.attempts,
    );
  const recheckRequired =
    isReview ||
    history?.some(({ sourceFindingIds }) => sourceFindingIds.length);
  const result = await c.ports.ordinary.requestCorrection({
    ...f.command,
    phase: "fixing",
    cardId,
    candidate: source.candidate,
    review: isReview ? source : null,
    failedCheck: isReview ? null : source,
    failedAttemptId: isReview ? null : source.attemptId,
    recheckId: recheckRequired ? randomUUID() : null,
    completed: starts?.attempts.length ?? 0,
    started: f.run.sessionsStarted,
    spentUsd: f.run.spentUsd,
    workerEffects: f.scopeSchedule?.workerEffects ?? [],
    attemptId,
    stepGeneration: step.generation,
    previousAttemptId: step.previousAttemptId,
    eventId: randomUUID(),
    uncertain: false,
  });
  if (result.kind !== "requested")
    return {
      kind: "wait",
      reason: "reason" in result ? result.reason : "correction-unavailable",
    };
  const approval = c.store.read((tx) =>
    tx.get<OrdinaryRoleApproval>("role-approval", [attemptId]),
  );
  if (approval?.kind !== "correction")
    blocked("correction-reservation-unverified");
  const w = await worker(
    c,
    facts(c),
    repository,
    attemptId,
    step.generation,
    cardId,
  );
  const a: ModelAssignment = {
    ...f.owner,
    id: randomUUID(),
    attemptId,
    sessionId: randomUUID(),
    actor: `correction:${attemptId}`,
    role: "correction",
    generation: step.generation,
    profileId: f.active.profile.id,
    requested: f.active.profile.roles.implementer,
    scope: { kind: "card", cardId },
    files: f.active.profile.cards.find(({ id }) => id === cardId)!.allowedFiles,
    worktree: w,
    input: f.head,
    reviewId: null,
    toolPolicy: "restricted-v1",
  };
  return runRole(
    c,
    a,
    approval,
    repository,
    signal,
    correctionBasis(c, attemptId, false),
  );
}

/** Complete an already captured result. An absent observation or an
 * interrupted candidate collection remains held under its original effect. */
export async function restoreStoppedOrdinaryRole(c: Context) {
  const f = facts(c);
  const slots = pendingEffects(c.store, f.run);
  if (slots.length !== 1) return;
  const { reservation, state } = slots[0]!;
  const target = reservation.target;
  if (
    state !== "executing" ||
    target.kind !== "model" ||
    target.sync ||
    target.assignment.role === "conflict-resolution"
  )
    return;
  const a = target.assignment;
  const { stop, observation, candidate } = c.store.read((tx) => ({
    stop: tx.get<RuntimeStop>("runtime-stop", [reservation.id]),
    observation: tx
      .all<RoleCompletionIntent["evidence"]["observation"]>("role-observation")
      .find((observed) => observed.reservationId === reservation.id),
    candidate: tx.get<Candidate>("delivery-candidate", [
      a.runId,
      a.planRef,
      a.attemptId,
    ]),
  }));
  if (
    !stop ||
    !same(stop.reservation, reservation) ||
    stop.observation.exit !== "stopped" ||
    !observation ||
    observation.exit !== "stopped" ||
    !same(observation.assignment, a) ||
    !same(observation.observed, stop.observation.observed) ||
    c.ports.roles.rejectedStructuredOutput(reservation.id) ||
    observation.result.kind === "failed" ||
    observation.result.kind === "cancelled" ||
    observation.result.kind === "uncertain"
  )
    return;
  if (observation.result.kind === "candidate") {
    if (
      !candidate ||
      candidate.tree !== observation.result.tree ||
      !same(candidate.changes, observation.result.changedPaths) ||
      !same(candidate.worktree, a.worktree)
    )
      return;
    git(c, f.owner).adapter.observeCandidate(candidate);
  }
  const command = {
    assignment: a,
    expectedVersion: f.run.version,
    reservationId: reservation.id,
    transitionId: randomUUID(),
    eventId: randomUUID(),
    observationId: observation.observationId,
  };
  const existing = c.ports.roles.completionFacts(command);
  if (!existing || existing.previous) return;
  const usage = await inventory(c, stop.reservation, stop.observation);
  const result = await recordRoleCompletion(
    command,
    existing,
    observeRoleCompletionPort(c.telemetry, c.ports.roles.completionPort(usage)),
  );
  if (result.kind !== "recorded")
    blocked("interrupted-role-completion-unverified");
}
