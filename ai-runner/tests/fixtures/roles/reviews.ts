import type { ModelAssignment } from "../../../src/domain/coordination/identity.js";
import {
  recordOrdinaryCheck,
  type OrdinaryCheckSubject,
  reserveOrdinaryCheck,
} from "../../../src/domain/coordination/ordinary-checks.js";
import {
  decideOrdinaryReview,
  requestOrdinaryCorrection,
} from "../../../src/domain/coordination/ordinary-delivery.js";
import {
  requestAuthorizedCorrection,
  type AuthorizedCorrectionIntent,
} from "../../../src/domain/delivery/correction.js";
import { reviewEvidence } from "../../../src/domain/operations.js";
import type {
  CorrectionBasis,
  CompletedCorrection,
} from "../../../src/interfaces/roles/correction.js";
import type {
  PreparedRole,
  RoleThread,
} from "../../../src/interfaces/roles/index.js";
import {
  checked,
  readyStep,
  scheduling,
} from "../../unit/delivery/fixtures.js";
import { fixture as checkFixture } from "../../unit/coordination/ordinary-check-fixtures.js";
import {
  admission,
  assign,
  priorThread,
  type findings,
} from "./assignments.js";

type Recovery = Readonly<{
  threads: readonly RoleThread[];
  correction: CorrectionBasis & { worker: CompletedCorrection };
  correctedAssignment: ModelAssignment;
  prior: Extract<PreparedRole["approval"], { kind: "ordinary-review" }>;
}>;

export async function reviewerAdmission(
  scope: "card" | "stage",
  recovery?: Recovery,
) {
  const f = checkFixture(scope);
  const checkId = recovery ? "fresh-check" : "current-check";
  const source = recovery ? correctedFixture(f, recovery) : f.port;
  const reserved = await reserveOrdinaryCheck(
    f.request(checkId),
    f.digest,
    source,
  );
  if (reserved.kind !== "reserved") throw Error(JSON.stringify(reserved));
  const checkedOutcome = await recordOrdinaryCheck(
    await f.observe(checkId, true),
    source,
  );
  if (checkedOutcome.kind !== "recorded")
    throw Error(JSON.stringify(checkedOutcome));
  const basis = f.run();
  const { candidate, ref, origin, head } = {
    candidate: basis.subject.tree,
    ref: basis.subject.ref,
    origin: basis.subject.origin,
    head: basis.subject.head,
  };
  const receipt = f.records.get(checkId)!.execution.receipt;
  const command = {
    state: basis.state,
    planRef: f.owner.planRef,
    digest: f.digest,
    operator: f.operator,
    authority: f.authority,
    expectedVersion: basis.version,
    observedHead: head,
    phase: "checked",
    scope: origin ? { kind: "card", cardId: origin.cardId } : { kind: "stage" },
    links: basis.links,
    candidate,
    candidateRef: ref,
    observedRef: ref,
    observedTree: candidate,
    checkBindings: [{ recipeId: receipt.recipeId, receiptId: receipt.id }],
    checkReceipts: [receipt],
    attempts: { [receipt.recipeId]: receipt.attemptId },
    worker: origin?.worker ?? "stage-contributors",
    workerAttemptId: origin?.attemptId ?? null,
    reviewer: recovery ? "fresh-independent" : "independent",
    attemptId: recovery ? "fresh-review-attempt" : "review-attempt",
    assignmentId: recovery ? "fresh-review-assignment" : "review-assignment",
    stepGeneration: recovery ? 2 : 1,
    previousAttemptId: recovery?.prior.intent.attemptId ?? null,
    eventId: "review-reserved",
    workerExited: true,
    workerEffects: [],
    started: 1,
    spentUsd: "0",
    uncertain: false,
  };
  const authorize = decideOrdinaryReview(command, f.digest, {
    ...source,
    activeEffects: () => [],
    schedule: () =>
      scheduling(
        "checked",
        recovery ? ["B"] : [],
        [],
        [],
        origin?.cardId ?? null,
      ),
    currentSubject: () => checked(command, origin?.generation, !!recovery),
    step: readyStep(command.stepGeneration, command.previousAttemptId),
    priorAttempt: (id: string) =>
      recovery && id === recovery.prior.intent.attemptId
        ? {
            runId: f.owner.runId,
            planRef: f.owner.planRef,
            role: "reviewer",
            scope: "card",
            cardId: origin?.cardId,
            generation: 1,
            attemptId: id,
            status: "completed",
          }
        : null,
    contributors: () => [
      ...["A", "B", "C"].map((cardId) => ({
        runId: f.owner.runId,
        planRef: f.owner.planRef,
        cardId,
        attemptId: `impl-${cardId}`,
        actor: `worker-${cardId}`,
        role: "implementer",
      })),
      ...(recovery && origin
        ? [
            {
              runId: f.owner.runId,
              planRef: f.owner.planRef,
              cardId: origin.cardId,
              attemptId: origin.attemptId,
              actor: origin.worker,
              role: "correction",
            },
          ]
        : []),
    ],
    ordinaryReview: () => null,
  });
  if (authorize.kind !== "eligible") throw Error(JSON.stringify(authorize));
  const approval = {
    kind: "ordinary-review" as const,
    ...authorize.reservation,
  };
  f.updateRun({ version: basis.version + 1 });
  return admission(approval, assign(approval), f.run().version, head, {
    ordinaryCheck: { run: f.run(), gate: f.gate() },
    priorThreads:
      recovery?.threads ??
      approval.intent.contributors.map((row) =>
        priorThread(f.owner, row.attemptId),
      ),
    ...(recovery ? { correction: recovery.correction } : {}),
    change: {
      head,
      tree: candidate,
      base: scope === "stage" ? basis.state.history.at(-1)!.head : head,
      paths: ["src/refund.ts"],
      diff: "diff --git a/src/refund.ts b/src/refund.ts\n-old refund\n+correct refund",
    },
  });
}

function correctedFixture(
  f: ReturnType<typeof checkFixture>,
  recovery: Recovery,
) {
  const view = recovery.correctedAssignment.worktree;
  const origin = {
    cardId: "B",
    attemptId: recovery.correction.worker.attemptId,
    worker: recovery.correction.worker.worker,
    path: view.path,
    generation: view.generation,
    claimId: view.claimId,
  };
  const subject: OrdinaryCheckSubject = {
    ...f.subject,
    phase: "ordinary-card",
    sourceId: "fresh-source",
    generation: f.subject.generation + 1,
    origin,
    tree: recovery.correction.worker.tree,
  };
  f.updateRun({
    subject,
    version: recovery.prior.expected.run.version + 12,
    phase: "fixing",
    corrections: ["B"],
  });
  const reservation = {
    ...f.claim!,
    attemptId: origin.attemptId,
    path: origin.path,
    generation: origin.generation,
    claimId: origin.claimId,
    step: "correction",
  };
  return {
    ...f.port,
    workerReservation: () => reservation,
    workerCompletion: () => ({
      runId: f.owner.runId,
      planRef: f.owner.planRef,
      cardId: origin.cardId,
      attemptId: origin.attemptId,
      claimId: origin.claimId,
      generation: origin.generation,
      kind: "role-completion",
      outcome: "completed",
      candidate: subject.tree,
      ref: subject.ref,
      worker: origin.worker,
    }),
    workerExit: () => ({
      status: "stopped" as const,
      owner: f.owner,
      origin,
      sourceId: subject.sourceId,
      head: subject.head,
      tree: subject.tree,
      ref: subject.ref,
      observedVersion: f.run().version,
    }),
  };
}

export async function correctionAdmission(
  prepared: PreparedRole,
  reports: readonly (typeof findings)[keyof typeof findings][],
  priorReviewThread: RoleThread,
) {
  const prior = prepared.approval;
  if (prior.kind !== "ordinary-review" || prior.intent.scope.kind !== "card")
    throw Error("expected card review");
  const { intent } = prior;
  const cardId = intent.subject.cardId;
  if (!cardId) throw Error("expected reviewed card");
  const originalTree = intent.candidate;
  const review = reviewEvidence.parse({
    version: 1,
    id: prepared.request.assignment.reviewId,
    attemptId: prepared.request.assignment.attemptId,
    planRef: intent.planRef,
    candidate: originalTree,
    reviewedRef: intent.candidateRef,
    scope: "card",
    worker: intent.worker,
    reviewer: intent.reviewer,
    findings: reports.map((f) => ({
      id: f.id,
      location: f.location,
      severity: f.priority,
      priority: f.severity,
      rule: f.rule,
      trigger: f.trigger,
      impact: f.impact,
      evidence: [f.evidence],
      reproduction: f.reproduction,
      expectedResolution: f.resolution,
    })),
  });
  const f = checkFixture("card");
  const intents: AuthorizedCorrectionIntent[] = [];
  const attemptId = "correct-B";
  const command = {
    state: intent.state,
    digest: f.digest,
    planRef: intent.planRef,
    operator: f.operator,
    authority: f.authority,
    expectedVersion: prior.expected.run.version + 5,
    phase: "fixing",
    observedHead: intent.observedHead,
    links: intent.links,
    cardId,
    candidate: originalTree,
    review,
    failedCheck: null,
    failedAttemptId: null,
    recheckId: "recheck-B",
    completed: 0,
    started: 2,
    spentUsd: "0",
    workerEffects: [],
    attemptId,
    stepGeneration: 1,
    previousAttemptId: null,
    eventId: "correction-reserved",
    uncertain: false,
  };
  const decided = await requestAuthorizedCorrection(command, {
    ...f.port,
    activeEffects: () => [],
    schedule: () => scheduling("fixing", [cardId]),
    step: readyStep(),
    correctionStarts: () => ({
      runId: intent.state.runId,
      planRef: intent.planRef,
      cardId,
      attempts: [],
    }),
    currentCorrection: () => ({
      runId: intent.state.runId,
      cardId,
      head: intent.observedHead,
      evidence: review,
    }),
    async apply(intent) {
      intents.push(intent);
      return { kind: "recorded" };
    },
  });
  if (decided.kind !== "requested") throw Error(JSON.stringify(decided));
  const correction = intents[0]!;
  const approval = { kind: "correction" as const, intent: correction };
  const slot = {
    kind: "correction-reservation",
    runId: correction.state.runId,
    planRef: correction.planRef,
    cardId,
    attemptId,
    originalTree,
    sourceReceiptId: review.id,
    sourceFindingIds: correction.sourceFindingIds,
    requiredFindingIds: correction.requiredFindings,
    recheckId: correction.recheckId,
  };
  const basis = {
    reservation: slot,
    earlier: [],
    sourceReviews: [review],
    previousChecks: prior.expected.proof.records,
  };
  const priorThreads = [...prepared.priorThreads, priorReviewThread];
  const input = await admission(
    approval,
    assign(approval),
    correction.expectedVersion + 1,
    correction.observedHead,
    { correction: basis, priorThreads },
  );
  return {
    input,
    async recheck(worker: CompletedCorrection, workerThread: RoleThread) {
      return reviewerAdmission("card", {
        correction: { ...basis, worker },
        prior,
        correctedAssignment: input.launch.assignment,
        threads: [...priorThreads, workerThread],
      });
    },
  };
}

export async function checkCorrectionAdmission() {
  const f = checkFixture("card");
  const checkId = "failed-check";
  const reserved = await reserveOrdinaryCheck(
    f.request(checkId),
    f.digest,
    f.port,
  );
  if (reserved.kind !== "reserved") throw Error(JSON.stringify(reserved));
  const checkedOutcome = await recordOrdinaryCheck(
    await f.observe(checkId, false),
    f.port,
  );
  if (checkedOutcome.kind !== "recorded")
    throw Error(JSON.stringify(checkedOutcome));
  const record = f.records.get(checkId)!;
  const receipt = record.execution.receipt;
  const subject = f.run().subject;
  const cardId = subject.origin!.cardId;
  const attemptId = "retry-checked-card";
  const intents: AuthorizedCorrectionIntent[] = [];
  const result = await requestOrdinaryCorrection(
    {
      state: f.run().state,
      digest: f.digest,
      planRef: f.owner.planRef,
      operator: f.operator,
      authority: f.authority,
      expectedVersion: f.run().version,
      phase: "fixing",
      observedHead: subject.head,
      links: f.run().links,
      cardId,
      candidate: subject.tree,
      review: null,
      failedCheck: receipt,
      failedAttemptId: record.attempt.id,
      recheckId: null,
      completed: 0,
      started: 1,
      spentUsd: "0",
      workerEffects: [],
      attemptId,
      stepGeneration: 1,
      previousAttemptId: null,
      eventId: "check-correction-reserved",
      uncertain: false,
    },
    f.digest,
    {
      ...f.port,
      activeEffects: () => [],
      schedule: () => scheduling("fixing", [cardId]),
      step: readyStep(),
      correctionStarts: () => ({
        runId: f.owner.runId,
        planRef: f.owner.planRef,
        cardId,
        attempts: [],
      }),
      currentCorrection: () => ({
        runId: f.owner.runId,
        cardId,
        head: subject.head,
        evidence: receipt,
      }),
      async reserveCorrection(intent) {
        intents.push(intent);
        return { kind: "recorded" };
      },
    },
  );
  if (result.kind !== "requested") throw Error(JSON.stringify(result));
  const intent = intents[0]!;
  const approval = { kind: "correction" as const, intent };
  return admission(
    approval,
    assign(approval),
    intent.expectedVersion + 1,
    subject.head,
    {
      priorThreads: [priorThread(f.owner, subject.origin!.attemptId)],
      correction: {
        reservation: {
          kind: "correction-reservation",
          runId: f.owner.runId,
          planRef: f.owner.planRef,
          cardId,
          attemptId,
          originalTree: subject.tree,
          sourceReceiptId: receipt.id,
          sourceFindingIds: [],
          requiredFindingIds: [],
          recheckId: null,
        },
        earlier: [],
        sourceReviews: [],
        previousChecks: [record],
      },
    },
  );
}
