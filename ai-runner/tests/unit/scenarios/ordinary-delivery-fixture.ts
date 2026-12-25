import { expect } from "vitest";
import {
  recordEffect,
  type EffectReservation,
  type EffectSlot,
} from "../../../src/domain/coordination/effects.js";
import { same } from "../../../src/domain/coordination/identity.js";
import {
  recordOrdinaryCheck,
  reserveOrdinaryCheck,
  type OrdinaryCheckRecord,
  type OrdinaryRun,
} from "../../../src/domain/coordination/ordinary-checks.js";
import {
  decideOrdinaryCardCommit,
  finishOrdinaryStage,
  recordOrdinaryReview,
  recordOrdinaryVerification,
  reserveOrdinaryReview,
  type OrdinaryReviewReservation,
  type OrdinaryVerificationPosition,
  type OrdinaryVerificationRecord,
} from "../../../src/domain/coordination/ordinary-delivery.js";
import { decideRoleLaunch } from "../../../src/domain/coordination/roles.js";
import { selectAction } from "../../../src/domain/delivery/action.js";
import {
  answerAndReplan,
  type ExecutionAnswerIntent,
} from "../../../src/domain/delivery/answers.js";
import {
  reserveAuthorized,
  type DeliveryReservationIntent,
} from "../../../src/domain/delivery/authorization.js";
import {
  recoverBlockedClaim,
  type BlockerRecoveryIntent,
} from "../../../src/domain/delivery/blocker-recovery.js";
import {
  registerClaim,
  type ClaimIntent,
} from "../../../src/domain/delivery/claim.js";
import {
  deliveryLink,
  validateDeliveryChain,
} from "../../../src/domain/delivery/links.js";
import {
  askExecutionQuestion,
  type AskIntent,
} from "../../../src/domain/delivery/questions.js";
import {
  recoverInterruptedCommit,
  type RecoveryIntent,
} from "../../../src/domain/delivery/recovery.js";
import type { PriorAttempt } from "../../../src/domain/delivery/steps.js";
import type { Subject } from "../../../src/domain/delivery/subject.js";
import { authorizeRecordedPlan } from "../../../src/domain/plans/transition.js";
import { fixture } from "../coordination/ordinary-check-fixtures.js";
import {
  blockerFacts,
  checked,
  codeReviewLookup,
  h0,
  readyStep,
  scheduling,
  workerRecord,
} from "../delivery/fixtures.js";

type Fixture = ReturnType<typeof fixture>;
type Link = OrdinaryRun["links"][number];
type Claim = ReturnType<typeof workerRecord>;
type Integration = RecoveryIntent["proof"] & {
  observed: RecoveryIntent["observed"];
};
type RoleLaunch = Parameters<typeof decideRoleLaunch>[0];
type EffectObservation = Parameters<typeof recordEffect>[0]["observation"];
type CodeReview = NonNullable<ReturnType<ReturnType<typeof codeReviewLookup>>>;
type LaunchApproval = NonNullable<
  Parameters<typeof decideRoleLaunch>[1]
>["approval"];
const recorded = { kind: "recorded" } as const;
const conflict = { kind: "conflict" } as const;
export const question = {
  id: "refund-policy",
  generation: 1,
  text: "Should partial refunds be allowed?",
  consequence: "A waits",
  recommendation: "Allow partial refunds",
  affectedIds: ["A"],
};
const askedAt = "2026-01-01T00:01:00Z";

function initialState(f: Fixture) {
  return {
    version: f.run().version,
    plan: f.run().state,
    links: [] as Link[],
    integrations: new Map<string, Integration>(),
    slots: new Map<string, EffectSlot>(),
    observations: new Map<string, EffectObservation>(),
    exited: new Set<string>(),
    checks: new Map<string, OrdinaryCheckRecord>(),
    reviewReservations: new Map<string, OrdinaryReviewReservation>(),
    codeReviews: new Map<string, CodeReview>(),
    starts: [] as string[],
    events: [] as string[],
    workers: new Map<string, Claim>(),
    deliveryReservations: new Map<string, DeliveryReservationIntent>(),
    completed: new Map<string, PriorAttempt>(),
    ask: null as AskIntent | null,
    answer: null as ExecutionAnswerIntent | null,
    blocker: null as ReturnType<typeof blockerFacts> | null,
    verification: null as OrdinaryVerificationRecord | null,
    position: {
      currentId: null,
      readyId: null,
    } as OrdinaryVerificationPosition,
    phase: "implementing" as OrdinaryRun["phase"],
  };
}

export function openRun(seed?: ReturnType<typeof initialState>, epoch = 0) {
  let checks = fixture("card");
  const { digest, authority } = checks;
  const store = seed ? structuredClone(seed) : initialState(checks);
  const plan = store.plan.history[0]!;
  const { owner: operator, runId, repository } = store.plan;
  const planRef = plan.ref;
  const owner = { runId, planRef, repository };
  const head = () => store.links.at(-1)?.commit ?? h0;
  let subject: Subject | null = null;
  const stopped = () =>
    store.ask &&
    store.workers.has(store.ask.attemptId) &&
    store.exited.has(store.ask.attemptId)
      ? [
          {
            cardId: store.ask.claim.cardId,
            status: "blocked-and-verified-stopped" as const,
          },
        ]
      : [];
  const blocked = () =>
    store.ask && !store.answer ? [...store.ask.affectedIds] : [];
  const common = () => ({
    state: store.plan,
    digest,
    planRef,
    operator,
    authority,
    expectedVersion: store.version,
    observedHead: head(),
    links: [...store.links],
  });
  const integration = (id: string) => store.integrations.get(id);
  const contributors = () =>
    [...store.slots.values()].flatMap(({ reservation: { target } }) =>
      target.kind === "model" &&
      target.assignment.scope.kind === "card" &&
      target.assignment.role === "implementer"
        ? [
            {
              runId: owner.runId,
              planRef,
              cardId: target.assignment.scope.cardId,
              attemptId: target.assignment.attemptId,
              actor: target.assignment.actor,
              role: "implementer",
            },
          ]
        : [],
    );
  const step = (
    runId: string,
    ref: string,
    role: "implementer" | "reviewer",
    scope: "card" | "stage",
    cardId: string | null,
  ) => {
    const prior =
      role === "implementer" && cardId === "A" && store.answer
        ? store.ask!.attemptId
        : null;
    const current = readyStep(prior ? 2 : 1, prior)(
      runId,
      ref,
      role,
      scope,
      cardId,
    );
    const started = [...store.slots.values()].some(
      ({ reservation: { target } }) =>
        target.kind === "model" &&
        target.assignment.role === role &&
        target.assignment.generation === current.generation &&
        (target.assignment.scope.kind === "card"
          ? target.assignment.scope.cardId
          : null) === cardId,
    );
    return started ? { ...current, status: "completed" } : current;
  };
  const publish = (eventId: string) => {
    store.version++;
    store.events.push(eventId);
  };
  function preview() {
    return selectAction({
      runId: owner.runId,
      planRef,
      reviewedPlanRef: planRef,
      approvedPlanRef: planRef,
      owner: operator,
      observedOwner: authority.actor,
      expectedHead: head(),
      observedHead: head(),
      uncertain: false,
      phase: store.phase,
      workerEffects: stopped(),
      cards: plan.plan.cards.map((card) => ({
        id: card.id,
        dependsOn: card.dependsOn,
        definesContract: card.definesContract ?? false,
        blocked: blocked().includes(card.id),
        active: stopped().some((worker) => worker.cardId === card.id),
        recorded: store.links.some((link) => link.cardId === card.id),
      })),
    });
  }
  async function reserve(cardId: string, attemptId: string) {
    const s = step(owner.runId, planRef, "implementer", "card", cardId);
    const workerEffects = stopped();
    const command = {
      ...common(),
      phase: "implementing",
      started: store.starts.length,
      spentUsd: "0",
      cardId,
      attemptId,
      stepGeneration: s.generation,
      previousAttemptId: s.previousAttemptId,
      uncertain: false,
      baseline: { kind: "none" },
      workerEffects,
      blockedCards: blocked(),
      activeCards: workerEffects.map((row) => row.cardId),
    };
    const outcome = await reserveAuthorized(command, {
      integration,
      step,
      priorAttempt: (id) => store.completed.get(id),
      schedule: () => scheduling("implementing", [], blocked(), stopped()),
      activeEffects: stopped,
      async apply(intent) {
        if (
          intent.expectedVersion !== store.version ||
          !same(intent.links, store.links) ||
          !same(intent.authority, authority) ||
          store.deliveryReservations.has(intent.attemptId)
        )
          return conflict;
        store.deliveryReservations.set(attemptId, intent);
        store.workers.set(
          attemptId,
          workerRecord(
            planRef,
            cardId,
            attemptId,
            head(),
            `claim-${attemptId}`,
            s.generation,
            "pending",
            `/workers/${attemptId}`,
          ),
        );
        publish(`reserve-${attemptId}`);
        return recorded;
      },
    });
    return { outcome, approved: store.deliveryReservations.get(attemptId) };
  }
  function effectState(reservation: EffectReservation) {
    const slot = store.slots.get(reservation.id)!;
    return {
      version: store.version,
      reservation,
      slot,
      state: slot.state,
      authority: {
        owner,
        reservationId: reservation.id,
        executor: `executor-${epoch}`,
        leaseId: `lease-${epoch}`,
        until: 10,
      },
      observation: store.observations.get(reservation.id) ?? null,
    };
  }
  const effectWriter = {
    async apply(
      intent: Parameters<Parameters<typeof recordEffect>[2]["apply"]>[0],
    ) {
      const current = effectState(intent.expected.reservation);
      if (!same(current, intent.expected)) return "conflict" as const;
      const { reservation } = current;
      store.slots.set(reservation.id, { reservation, state: intent.next });
      if (intent.disposition === "start") store.starts.push(reservation.id);
      publish(`effect-${reservation.id}-${intent.next}`);
      return "recorded" as const;
    },
  };
  async function startRole(
    assignment: RoleLaunch["assignment"],
    approval: LaunchApproval,
  ) {
    const { worktree, input, requested } = assignment;
    const launch = decideRoleLaunch(
      {
        assignment,
        expectedVersion: store.version,
        reservationId: assignment.attemptId,
        observedHead: head(),
        environment: {
          assignmentId: assignment.id,
          worktree,
          input,
          settings: requested,
          mode: "isolated",
          gitWrite: false,
          stateWrite: false,
          restricted: true,
        },
      },
      {
        assignment,
        registered: worktree,
        stateVersion: store.version,
        effectSlot: store.slots.get(assignment.attemptId) ?? null,
        approval,
        approvalProofId: plan.approval!.proofId,
        planReviewId: plan.review!.receiptId,
        ...(assignment.role === "reviewer"
          ? { ordinaryCheck: { run: checks.run(), gate: checks.gate() } }
          : {}),
      },
    );
    if (launch.kind !== "eligible")
      throw Error(
        `unverified launch ${assignment.attemptId}: ${JSON.stringify(launch)}`,
      );
    const { reservation } = launch;
    if (assignment.role === "reviewer") {
      checks.slots.set(reservation.id, { reservation, state: "reserved" });
      checks.updateRun({ version: checks.run().version + 1 });
      expect(
        await recordEffect(
          checks.startCommand(reservation.id),
          checks.effectFacts(reservation.id),
          checks.effectPort,
        ),
      ).toMatchObject({ kind: "started" });
      const observation = roleObservation(reservation);
      checks.setEffectObservation(reservation.id, observation);
      expect(
        await recordEffect(
          {
            kind: "recover",
            expectedVersion: checks.run().version,
            reservation,
            observation,
          },
          checks.effectFacts(reservation.id),
          checks.effectPort,
        ),
      ).toMatchObject({ state: "observed" });
      store.observations.set(reservation.id, observation);
      store.slots.set(reservation.id, checks.slots.get(reservation.id)!);
      store.exited.add(reservation.id);
      store.starts.push(reservation.id);
      store.version = checks.run().version;
      store.events.push(`effect-${reservation.id}-executing`);
      return;
    }
    store.slots.set(reservation.id, { reservation, state: "reserved" });
    publish(`effect-${reservation.id}-reserved`);
    const facts = effectState(reservation);
    expect(
      await recordEffect(
        {
          kind: "start",
          expectedVersion: facts.version,
          reservation,
          authority: facts.authority,
          now: 1,
          observation: null,
        },
        facts,
        effectWriter,
      ),
    ).toMatchObject({ kind: "started" });
  }
  function modelView(
    id: string,
    generation: number,
    ref: string,
    worker?: Claim,
  ) {
    return {
      ...owner,
      id: `view-${id}`,
      path: worker?.path ?? `/workers/${id}`,
      ref,
      claimId: worker?.claimId ?? `claim-${id}`,
      head: head(),
      generation,
      attemptId: id,
      access: worker ? ("write" as const) : ("read" as const),
    };
  }
  async function implement(
    cardId: string,
    attemptId: string,
    actor = `worker-${cardId}`,
  ) {
    const { outcome, approved } = await reserve(cardId, attemptId);
    if (outcome.kind !== "reserved" || !approved)
      throw Error(`reservation failed ${cardId}: ${JSON.stringify(outcome)}`);
    const worker = store.workers.get(attemptId)!;
    const claim = {
      id: worker.claimId,
      generation: worker.generation,
      cardId,
      path: worker.path,
      head: worker.head,
      attemptId,
    };
    expect(
      await registerClaim(
        {
          ...common(),
          cardId,
          attemptId,
          claimId: claim.id,
          generation: claim.generation,
          observedGeneration: claim.generation,
          path: claim.path,
          observedPath: claim.path,
          phase: "pending",
          uncertain: false,
        },
        {
          workerReservation: (id) => store.workers.get(id),
          integration,
          async apply(intent: ClaimIntent) {
            if (
              intent.expectedVersion !== store.version ||
              !same(intent.reservation, store.workers.get(attemptId))
            )
              return conflict;
            store.workers.set(attemptId, { ...worker, status: "registered" });
            publish(`claim-${attemptId}`);
            return recorded;
          },
        },
      ),
    ).toMatchObject({ kind: "registered" });
    const ref = `refs/heads/codex/${attemptId}`;
    const worktree = modelView(attemptId, worker.generation, ref, worker);
    await startRole(
      {
        ...owner,
        id: `assign-${attemptId}`,
        attemptId,
        generation: worker.generation,
        role: "implementer",
        scope: { kind: "card", cardId },
        actor,
        sessionId: `session-${attemptId}`,
        profileId: plan.profile.id,
        requested: plan.profile.roles.implementer,
        worktree,
        files: ["src/**"],
        input: head(),
        reviewId: null,
        toolPolicy: "restricted-v1",
      },
      { kind: "delivery", intent: approved },
    );
    return { claim, worktree, actor, ref };
  }
  async function finishWorker(id: string) {
    const { reservation, state } = store.slots.get(id)!;
    expect(state).toBe("executing");
    const observation = roleObservation(reservation);
    store.observations.set(id, observation);
    expect(
      await recordEffect(
        {
          kind: "recover",
          expectedVersion: store.version,
          reservation,
          observation,
        },
        effectState(reservation),
        effectWriter,
      ),
    ).toMatchObject({ kind: "reconciled", state: "observed" });
    // The effect confirms a start. A separate observation confirms that the worker has exited.
    store.exited.add(id);
  }
  async function openQuestion(
    implementation: Awaited<ReturnType<typeof implement>>,
  ) {
    const { claim } = implementation;
    await finishWorker(claim.attemptId);
    store.blocker = blockerFacts(planRef, claim, question);
    expect(
      await askExecutionQuestion(
        {
          ...common(),
          attemptId: claim.attemptId,
          claimId: claim.id,
          claimGeneration: claim.generation,
          questionId: question.id,
          generation: question.generation,
          priorGeneration: 0,
          affectedIds: question.affectedIds,
          questionText: question.text,
          consequence: question.consequence,
          recommendation: question.recommendation,
          existingOpen: false,
          eventId: "question-open",
          at: askedAt,
        },
        {
          integration,
          blocker: () => store.blocker,
          claim: () => ({
            ...claimProjection(claim),
            runId: owner.runId,
            planRef,
          }),
          async apply(intent) {
            if (
              intent.expectedVersion !== store.version ||
              store.ask ||
              !same(intent.blocker, store.blocker)
            )
              return conflict;
            store.ask = intent;
            publish(intent.eventId);
            return recorded;
          },
        },
      ),
    ).toMatchObject({ kind: "asked", questionId: question.id });
  }
  async function resume() {
    const freshAuthority = {
      actor: operator,
      proofId: `resume-proof-${epoch}`,
    };
    const result = await authorizeRecordedPlan(
      {
        command: {
          state: store.plan,
          planRef,
          digest,
          operator,
          repository: owner.repository,
          head: plan.head,
        },
        expectedStateVersion: store.version,
        authority: freshAuthority,
      },
      {
        async verify(intent) {
          return same(intent.state, store.plan) &&
            intent.expectedStateVersion === store.version &&
            intent.head === plan.head &&
            intent.approvalProofId === plan.approval!.proofId &&
            intent.reviewReceiptId === plan.review!.receiptId &&
            same(intent.authority, freshAuthority)
            ? { kind: "verified" }
            : conflict;
        },
      },
    );
    expect(result.kind).toBe("authorized");
    expect(
      validateDeliveryChain(
        plan,
        owner.runId,
        planRef,
        store.links.map((link) => deliveryLink.parse(link)),
        { integration },
      ),
    ).toMatchObject({ head: head(), cards: ["C"] });
    for (const id of [store.ask!.attemptId, "update-C"]) {
      const { reservation } = store.slots.get(id)!;
      const facts = effectState(reservation);
      expect(
        await recordEffect(
          {
            kind: "recover",
            expectedVersion: facts.version,
            reservation,
            observation: facts.observation,
          },
          facts,
          effectWriter,
        ),
      ).toMatchObject({ kind: "rejected", reason: "effect-not-recoverable" });
      expect(
        await recordEffect(
          {
            kind: "start",
            expectedVersion: facts.version,
            reservation,
            authority: facts.authority,
            now: 1,
            observation: null,
          },
          facts,
          effectWriter,
        ),
      ).toMatchObject({ kind: "rejected", reason: "effect-already-settled" });
    }
  }
  async function clarify() {
    const ask = store.ask!;
    const worker = store.workers.get(ask.attemptId)!;
    const claim = {
      id: worker.claimId,
      generation: worker.generation,
      cardId: worker.cardId,
      path: worker.path,
      head: worker.head,
      attemptId: worker.attemptId,
    };
    expect(
      await recoverBlockedClaim(
        {
          ...common(),
          claim,
          observedClaim: claim,
          role: "implementer",
          workerStatus: "verified-stopped",
          question,
          marker: {
            claimId: claim.id,
            claimGeneration: claim.generation,
            attemptId: claim.attemptId,
            questionId: question.id,
            questionGeneration: question.generation,
          },
          questionRecorded: true,
          eventId: "release-stopped-claim",
        },
        {
          integration,
          blocker: () => store.blocker,
          async apply(intent: BlockerRecoveryIntent) {
            if (
              intent.expectedVersion !== store.version ||
              !same(intent.links, store.links) ||
              !store.ask ||
              store.answer
            )
              return conflict;
            store.workers.delete(intent.claim.attemptId);
            store.completed.set(intent.claim.attemptId, {
              runId: owner.runId,
              planRef,
              role: "implementer",
              scope: "card",
              cardId: intent.claim.cardId,
              generation: intent.claim.generation,
              attemptId: intent.claim.attemptId,
              status: "verified-stopped",
            });
            publish(intent.eventId);
            return recorded;
          },
        },
      ),
    ).toMatchObject({ kind: "recovered" });
    expect(
      await answerAndReplan(
        {
          ...common(),
          workerEffects: stopped(),
          eventId: "clarification",
          question: {
            id: ask.questionId,
            generation: ask.generation,
            affectedCards: ask.affectedIds,
            text: ask.questionText,
            askedAt: ask.at,
            answer: null,
          },
          generation: ask.generation,
          answer: question.recommendation,
          answerKind: "clarification",
          at: "2026-01-01T00:02:00Z",
        },
        {
          integration,
          recordedAnswer: () => null,
          async apply(intent) {
            if (
              intent.expectedVersion !== store.version ||
              store.answer ||
              store.ask?.questionId !== intent.previousQuestion.id ||
              store.ask.generation !== intent.previousQuestion.generation ||
              !same(intent.authority, authority)
            )
              return conflict;
            store.plan = intent.state;
            store.answer = intent;
            publish(intent.event.id);
            return recorded;
          },
        },
      ),
    ).toMatchObject({ kind: "answered" });
  }

  async function checkedReview(
    tree: string,
    implementation?: Awaited<ReturnType<typeof implement>>,
  ) {
    const claim = implementation?.claim;
    const cardId = claim?.cardId ?? null;
    const label = cardId ?? "stage";
    const ref = implementation?.ref ?? plan.profile.target.branch;
    const worker = implementation?.actor ?? "stage-worker";
    const reviewer = `reviewer-${label}`;
    checks = fixture(claim ? "card" : "stage");
    checks.updateRun({
      state: store.plan,
      version: store.version,
      links: store.links,
      blockedCards: blocked(),
      workerEffects: stopped(),
      subject: {
        owner,
        head: head(),
        tree,
        ref,
        clean: !claim,
        sourceId: `source-${label}`,
        generation: store.version,
        ...(claim
          ? {
              phase: "ordinary-card",
              origin: {
                cardId: claim.cardId,
                attemptId: claim.attemptId,
                claimId: claim.id,
                generation: claim.generation,
                path: claim.path,
                worker,
              },
            }
          : { phase: "ordinary-stage", origin: null }),
      },
    });
    const runSubject = checks.run().subject;
    const port = {
      ...checks.port,
      integration,
      contributors,
      workerReservation: (id: string) => store.workers.get(id) ?? null,
      workerCompletion: (id: string) =>
        claim?.attemptId === id && store.exited.has(id)
          ? {
              runId: owner.runId,
              planRef,
              cardId,
              claimId: claim.id,
              generation: claim.generation,
              attemptId: id,
              candidate: tree,
              ref,
              worker,
              kind: "role-completion",
              outcome: "completed",
            }
          : null,
      workerExit: (id: string) =>
        claim?.attemptId === id && runSubject.origin && store.exited.has(id)
          ? {
              status: "stopped" as const,
              owner,
              origin: runSubject.origin,
              sourceId: runSubject.sourceId,
              head: head(),
              tree,
              ref,
              observedVersion: runSubject.generation,
            }
          : null,
      currentSubject: () => subject,
      activeEffects: stopped,
      step,
      schedule: () =>
        scheduling(checks.run().phase, [], blocked(), stopped(), cardId),
      ordinaryReview: (id: string) => store.reviewReservations.get(id) ?? null,
      codeReview: (id: string) => store.codeReviews.get(id) ?? null,
    };
    const id = `checker-${label}`;
    const checker = await reserveOrdinaryCheck(
      checks.request(id, cardId ? `check-${cardId}` : "stage-check"),
      digest,
      port,
    );
    if (checker.kind !== "reserved")
      throw Error(`checker denied ${label}: ${JSON.stringify(checker)}`);
    expect(
      await recordEffect(
        checks.startCommand(checker.effect.id),
        checks.effectFacts(id),
        checks.effectPort,
      ),
    ).toMatchObject({ kind: "started" });
    const completion = await checks.observe(id, true, false);
    const execution = checks.execution();
    if (cardId && execution.receipt.scope === "card")
      checks.changeExecution({
        ...execution,
        receipt: { ...execution.receipt, cardId },
      });
    expect(await recordOrdinaryCheck(completion, port)).toMatchObject({
      disposition: "passed",
    });
    const observation = checks.records.get(id)!;
    store.checks.set(id, observation);
    const receipt = observation.execution.receipt;
    store.version = checks.run().version;
    store.events.push(...checks.events);
    const checkBindings = [
      { recipeId: receipt.recipeId, receiptId: receipt.id },
    ];
    const attempts = { [receipt.recipeId]: receipt.attemptId };
    const review = {
      version: 1,
      id: `review-${label}`,
      planRef,
      attemptId: `reviewer-${label}`,
      candidate: tree,
      reviewedRef: ref,
      scope: claim ? "card" : "stage",
      worker,
      reviewer,
      findings: [],
    };
    const request = {
      ...common(),
      phase: "checked",
      candidate: tree,
      candidateRef: ref,
      observedRef: ref,
      observedTree: tree,
      scope: claim
        ? { kind: "card" as const, cardId: claim.cardId }
        : { kind: "stage" as const },
      worker,
      workerAttemptId: claim?.attemptId ?? null,
      reviewer,
      assignmentId: `assign-${review.attemptId}`,
      attemptId: review.attemptId,
      stepGeneration: 1,
      previousAttemptId: null,
      eventId: `reserve-review-${label}`,
      checkBindings,
      attempts,
      checkReceipts: [receipt],
      workerExited: true,
      workerEffects: stopped(),
      started: store.starts.length,
      spentUsd: "0",
      uncertain: false,
    };
    subject = {
      ...checked(request, claim?.generation),
      phase: "checked",
      checkReceipts: [receipt],
    };
    expect(
      await reserveOrdinaryReview(request, digest, {
        ...port,
        async reserveReview(intent) {
          if (
            !same(intent.expected.run, checks.run()) ||
            !same(intent.expected.proof.gate, checks.gate())
          )
            return conflict;
          store.reviewReservations.set(intent.intent.attemptId, intent);
          publish(intent.intent.eventId);
          checks.updateRun({ version: store.version });
          return recorded;
        },
      }),
    ).toMatchObject({ kind: "reserved" });
    const view = modelView(
      review.attemptId,
      1,
      `refs/heads/codex/${review.attemptId}`,
    );
    await startRole(
      {
        ...owner,
        id: request.assignmentId,
        attemptId: review.attemptId,
        generation: 1,
        role: "reviewer",
        scope: request.scope,
        actor: reviewer,
        sessionId: `session-${review.attemptId}`,
        profileId: plan.profile.id,
        worktree: view,
        requested: plan.profile.roles.reviewer,
        files: [],
        input: tree,
        reviewId: review.id,
        toolPolicy: "restricted-v1",
        reviewSubject: {
          worker,
          ref,
          head: head(),
          claimId: claim?.id ?? null,
          generation: claim?.generation ?? null,
          workerAttemptId: claim?.attemptId ?? null,
        },
      },
      {
        kind: "ordinary-review",
        ...store.reviewReservations.get(review.attemptId)!,
      },
    );
    subject = {
      ...subject!,
      reviewAttemptId: review.attemptId,
      reviewId: review.id,
    };
    const assignment = {
      kind: "review-assignment",
      runId: owner.runId,
      planRef,
      scope: review.scope,
      cardId,
      candidate: tree,
      ref,
      attemptId: review.attemptId,
      submissionId: review.id,
      worker,
      reviewer,
      subject,
    };
    const submission = {
      reviewId: review.id,
      reviewer,
      ref,
      tree,
      findings: [],
    };
    const { observedHead: _head, links: _links, ...resultCommon } = common();
    expect(
      await recordOrdinaryReview(
        {
          ...resultCommon,
          phase: "checked",
          kind: "review",
          attemptId: review.attemptId,
          eventId: `review-result-${label}`,
          submission,
        },
        digest,
        {
          reviewAssignment: () => ({
            worker,
            reviewer,
            ref,
            tree,
            scope: request.scope.kind,
          }),
          reviewSubmissionBound: (id, value) =>
            id === review.id && same(value, submission),
          reviewRecorded: () => false,
          correctionSubmissionBound: () => false,
          correctionAssignment: () => null,
          correctionRecorded: () => false,
          requirementChanged: () => false,
        },
        {
          ...port,
          assignment: (id) => (id === review.attemptId ? assignment : null),
          async recordReview(intent, expected) {
            if (
              !same(expected.run, checks.run()) ||
              !same(intent.subject, subject) ||
              intent.result.kind !== "passed"
            )
              return conflict;
            store.codeReviews.set(review.id, {
              ...codeReviewLookup(
                review,
                cardId,
                head(),
                [receipt],
                claim?.attemptId ?? null,
              )(review.id)!,
              workerGeneration: claim?.generation ?? null,
            });
            subject = {
              ...intent.subject,
              checkReceipts: [...intent.subject.checkReceipts],
              phase: "reviewed",
            };
            publish(intent.eventId);
            checks.updateRun({ version: store.version, phase: "reviewed" });
            return recorded;
          },
        },
      ),
    ).toMatchObject({ kind: "passed" });
    return {
      port,
      evidence: { checkBindings, attempts, checkReceipts: [receipt], review },
    };
  }
  async function completeCard(cardId: string, attemptId: string, hash: string) {
    const implementation = await implement(cardId, attemptId);
    await finishWorker(attemptId);
    const commit = hash.repeat(40);
    const { port, evidence } = await checkedReview(commit, implementation);
    const intent = {
      version: 1,
      runId: owner.runId,
      planRef,
      cardId,
      parent: head(),
      commit,
      tree: commit,
      checkReceipts: evidence.checkBindings,
      reviewReceiptId: evidence.review.id,
    };
    const worktree = implementation.worktree;
    const gitCommonDirectory = "/fixture/repo/.git";
    const { checkBindings: _bindings, ...checkedEvidence } = evidence;
    const commitIntent = decideOrdinaryCardCommit(
      {
        ...common(),
        ...checkedEvidence,
        phase: "reviewed",
        eventId: `prepare-${cardId}`,
        workerEffects: stopped(),
        integrationId: `commit-${cardId}`,
        intent,
        correction: null,
      },
      {
        reservationId: `update-${cardId}`,
        expectedVersion: store.version,
        taskRef: "refs/heads/task",
        taskHead: head(),
        resultTree: commit,
        allowedPaths: ["src/**"],
        worktree,
        gitCommonDirectory,
        effectSlot: null,
        observation: {
          kind: "linked",
          worktree,
          canonicalPath: worktree.path,
          gitCommonDirectory,
          worker: "stopped",
          dirtyPaths: ["src/feature.ts"],
          unsafePaths: [],
        },
      },
      digest,
      port,
    );
    if (commitIntent.kind !== "eligible")
      throw Error(
        `ordinary commit denied ${cardId}: ${JSON.stringify(commitIntent)}`,
      );
    const { reservation } = commitIntent;
    checks.reserveEffect(reservation);
    expect(
      await recordEffect(
        checks.startCommand(reservation.id),
        checks.effectFacts(reservation.id),
        checks.effectPort,
      ),
    ).toMatchObject({ kind: "started" });
    const observation = {
      id: `observed-${cardId}`,
      reservationId: reservation.id,
      owner,
      target: reservation.target,
      status: "observed" as const,
      result: {
        kind: "ref-updated" as const,
        update: commitIntent.update,
        clean: true,
      },
    };
    checks.setEffectObservation(reservation.id, observation);
    expect(
      await recordEffect(
        {
          kind: "recover",
          expectedVersion: checks.run().version,
          reservation,
          observation,
        },
        checks.effectFacts(reservation.id),
        checks.effectPort,
      ),
    ).toMatchObject({ state: "observed" });
    store.version = checks.run().version;
    store.slots.set(reservation.id, checks.slots.get(reservation.id)!);
    store.observations.set(reservation.id, observation);
    const pending = commitIntent.delivery.proof;
    const observed = { commit, tree: commit, parents: [head()], clean: true };
    const { observedHead: _recoveryHead, ...recoveryBasis } = common();

    const recovery = await recoverInterruptedCommit(
      { ...recoveryBasis, intent, observed, eventId: `commit-${cardId}` },
      {
        integration,
        pendingCommit: () =>
          store.slots.get(reservation.id)?.state === "observed"
            ? pending
            : null,
        async apply(receipt: RecoveryIntent) {
          if (
            receipt.expectedVersion !== store.version ||
            !same(receipt.proof, pending) ||
            store.integrations.has(receipt.proof.link.id)
          )
            return conflict;
          store.integrations.set(receipt.proof.link.id, {
            ...receipt.proof,
            observed: receipt.observed,
          });
          store.links.push(receipt.proof.link);
          store.workers.delete(attemptId);
          publish(receipt.eventId);
          return recorded;
        },
      },
    );
    if (recovery.kind !== "recorded") throw Error(JSON.stringify(recovery));
  }
  async function handoff() {
    const { port, evidence } = await checkedReview(head());
    const stage = {
      ...common(),
      ...evidence,
      candidate: head(),
      observedTree: head(),
      observedRef: plan.profile.target.branch,
      phase: "reviewed",
      clean: true,
      workerEffects: stopped(),
      verificationId: "final-verification",
      eventId: "verify",
    };
    const stagePort = {
      ...port,
      ordinaryVerification: (id: string) =>
        store.verification?.verification.id === id ? store.verification : null,
      verificationPosition: () => store.position,
    };
    const result = await recordOrdinaryVerification(stage, digest, {
      ...stagePort,
      async recordVerification(intent) {
        if (
          !same(intent.expected.run, checks.run()) ||
          !same(intent.position, store.position) ||
          store.verification
        )
          return conflict;
        store.verification = intent.record;
        store.position = intent.nextPosition;
        store.phase = "verified";
        publish(intent.record.eventId);
        checks.updateRun({ version: store.version, phase: store.phase });
        return recorded;
      },
    });
    if (result.kind !== "verified")
      throw Error(`stage verification failed: ${JSON.stringify(result)}`);
    expect(preview()).toEqual({ kind: "ready" });
    const { links: _links, ...finishCommon } = common();
    expect(
      await finishOrdinaryStage(
        {
          ...finishCommon,
          observedTree: head(),
          observedRef: stage.observedRef,
          clean: true,
          phase: "verified",
          action: "ready",
          verification: result.verification,
          acceptance: null,
          eventId: "handoff",
        },
        digest,
        {
          ...stagePort,
          acceptance: () => null,
          async finish(intent) {
            if (
              !same(intent.expected.run, checks.run()) ||
              !same(intent.position, store.position)
            )
              return conflict;
            store.position = intent.nextPosition;
            store.phase = "ready";
            publish(intent.intent.eventId);
            return recorded;
          },
        },
      ),
    ).toMatchObject({ kind: "ready", verificationId: "final-verification" });
  }

  return {
    store,
    reserve,
    implement,
    openQuestion,
    completeCard,
    preview,
    resume,
    clarify,
    handoff,
  };
}

function roleObservation(reservation: EffectReservation) {
  const { target } = reservation;
  if (target.kind !== "model") throw Error("expected a model reservation");
  return {
    id: `observed-${reservation.id}`,
    reservationId: reservation.id,
    owner: reservation.owner,
    target,
    status: "observed" as const,
    result: {
      kind: "model-started" as const,
      assignment: target.assignment,
      sessionId: target.assignment.sessionId,
    },
  };
}

function claimProjection(claim: {
  id: string;
  generation: number;
  cardId: string;
  head: string;
  attemptId: string;
}) {
  const { id, generation, cardId, head, attemptId } = claim;
  return { id, generation, cardId, head, attemptId };
}
