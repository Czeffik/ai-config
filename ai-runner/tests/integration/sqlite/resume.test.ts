import {
  askExecutionQuestion,
  answerExecutionQuestion,
} from "../../../src/domain/delivery/questions.js";
import { recoverBlockedClaim } from "../../../src/domain/delivery/blocker-recovery.js";
import { expect, it } from "vitest";
import { recordDelivery } from "../../../src/domain/coordination/delivery.js";
import { recordEffect } from "../../../src/domain/coordination/effects.js";
import { recordRoleCompletion } from "../../../src/domain/coordination/roles.js";
import { reserveStart } from "../../../src/domain/delivery/reservation.js";
import { registerClaim } from "../../../src/domain/delivery/claim.js";
import { transitionPlan } from "../../../src/domain/plans/transition.js";
import type { ModelAssignment } from "../../../src/domain/coordination/identity.js";
import { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import { approvedRun, temporaryHome } from "./fixtures.js";

async function startedRole(store: ReturnType<typeof openSqliteRunner>) {
  const { f, active, owner, scope } = await approvedRun(store);
  const version = () => store.readRun(owner.runId)!.version;
  expect(await reserveStart(f, scope.reservations)).toMatchObject({
    kind: "reserved",
  });
  const worktree = {
    ...owner,
    id: "view",
    claimId: "claim",
    generation: 1,
    attemptId: f.attemptId,
    path: "/workers/one",
    ref: "refs/heads/codex/view",
    head: f.observedHead,
    access: "write" as const,
  };
  expect(scope.effects.declareWorktree(worktree)).toBe("recorded");
  expect(
    scope.effects.reserveWorktree(
      {
        kind: "materialize",
        owner,
        worktree,
        expectedVersion: version(),
        reservationId: "create",
        observed: { kind: "absent", canonicalPath: worktree.path },
        proof: null,
      },
      "/workers",
      "/fixture/repo/.git",
    ),
  ).toBe("recorded");
  async function start(id: string) {
    const authority = {
      owner,
      reservationId: id,
      executor: "executor",
      leaseId: `lease:${id}`,
      until: 10,
    };
    expect(scope.effects.authorize(authority)).toBe("recorded");
    const facts = scope.effects.facts(id)!;
    const command = {
      reservation: facts.reservation,
      expectedVersion: facts.version,
      kind: "start" as const,
      observation: null,
      authority,
      now: 1,
    };
    expect(
      await recordEffect(command, facts, scope.effects.port),
    ).toMatchObject({ kind: "started" });
    expect(
      await recordEffect(command, facts, scope.effects.port),
    ).toMatchObject({ kind: "rejected" });
  }
  await start("create");
  const create = scope.effects.facts("create")!;
  const linked = {
    id: "linked",
    reservationId: "create",
    owner,
    target: create.reservation.target,
    status: "observed" as const,
    result: { kind: "worktree-created" as const, worktree },
  };
  expect(scope.effects.observe(linked)).toBe("recorded");
  expect(
    await recordEffect(
      {
        kind: "recover",
        reservation: create.reservation,
        expectedVersion: version(),
        observation: linked,
      },
      scope.effects.facts("create"),
      scope.effects.port,
    ),
  ).toMatchObject({ kind: "reconciled" });
  expect(
    await registerClaim(
      {
        state: f.state,
        digest: f.digest,
        planRef: f.planRef,
        operator: f.operator,
        authority: f.authority,
        expectedVersion: version(),
        observedHead: f.observedHead,
        links: [],
        cardId: f.cardId,
        attemptId: f.attemptId,
        claimId: worktree.claimId,
        generation: 1,
        observedGeneration: 1,
        path: worktree.path,
        observedPath: worktree.path,
        phase: "pending",
        uncertain: false,
      },
      scope.recovery.claim,
    ),
  ).toMatchObject({ kind: "registered" });
  const assignment: ModelAssignment = {
    ...owner,
    id: "assignment",
    attemptId: f.attemptId,
    generation: 1,
    role: "implementer",
    scope: { kind: "card", cardId: f.cardId },
    actor: "worker",
    sessionId: "session",
    profileId: active.profile.id,
    requested: active.profile.roles.implementer,
    worktree,
    files: ["src/**"],
    input: worktree.head,
    reviewId: null,
    toolPolicy: "restricted-v1",
  };
  expect(scope.roles.bindAssignment(assignment)).toBe("recorded");
  expect(
    scope.roles.reserveLaunch({
      assignment,
      expectedVersion: version(),
      reservationId: "launch",
      observedHead: worktree.head,
      environment: {
        assignmentId: assignment.id,
        settings: assignment.requested,
        worktree,
        input: assignment.input,
        mode: "isolated",
        gitWrite: false,
        stateWrite: false,
        restricted: true,
      },
    }),
  ).toBe("recorded");
  await start("launch");
  function complete(
    result: Parameters<typeof scope.roles.observe>[0]["result"],
  ) {
    const observation = {
      assignment,
      reservationId: "launch",
      observationId: "stopped",
      exit: "stopped" as const,
      observed: { model: null, effort: null },
      result,
    };
    expect(scope.roles.observe(observation)).toBe("recorded");
    const command = {
      assignment,
      expectedVersion: version(),
      reservationId: "launch",
      transitionId: "result",
      eventId: "role-result",
      observationId: observation.observationId,
    };
    return recordRoleCompletion(
      command,
      scope.roles.completionFacts(command)!,
      scope.roles.completionPort(),
    );
  }
  const amount = {
    identity: {
      runId: owner.runId,
      approvedRef: owner.planRef,
      attemptId: assignment.attemptId,
      assignmentId: assignment.id,
      role: assignment.role,
      scope: "card" as const,
      scopeId: f.cardId,
      segmentId: "segment",
    },
    receiptId: "trusted-usage",
    mode: "incremental" as const,
    epoch: "initial",
    sequence: 0,
    input: 20,
    cachedInput: 0,
    output: 4,
    reasoning: 0,
    context: null,
    chargeUsd: "3",
  };
  const inventory = {
    id: "closed-inventory",
    assignment,
    phase: "closed" as const,
    segments: [
      {
        id: "segment",
        sessionId: assignment.sessionId,
        evidenceId: amount.receiptId,
        state: "observed" as const,
      },
    ],
    observations: [amount],
  };
  const plan = {
    operator: f.operator,
    digest: f.digest,
    at: "2026-01-01T00:02:00Z",
  };
  const replan = () =>
    transitionPlan(
      {
        action: "replan",
        eventId: "replan",
        expectedStateVersion: version(),
        authority: f.authority,
        command: {
          ...plan,
          state: store.readRun(owner.runId)!.state,
          planRef: owner.planRef,
          reason: "Update fixture requirements",
        },
      },
      scope.transition,
    );
  const save = () =>
    transitionPlan(
      {
        action: "save",
        eventId: "new-plan",
        expectedStateVersion: version(),
        authority: f.authority,
        command: {
          ...plan,
          state: store.readRun(owner.runId)!.state,
          plan: active.plan,
          profile: active.profile,
        },
      },
      scope.transition,
    );
  return {
    f,
    owner,
    scope,
    worktree,
    assignment,
    inventory,
    version,
    replan,
    save,
    complete,
  };
}

const candidate = {
  kind: "candidate" as const,
  tree: "b".repeat(40),
  changedPaths: ["src/change.ts"],
};

it("retains the live reservation and rejects replan until it settles", async () => {
  // given: an executing role that still belongs to the currently approved plan
  using temp = temporaryHome();
  using store = openSqliteRunner(temp.home);
  const { owner, scope, version, replan, save, complete } =
    await startedRole(store);
  const before = version();
  // when: the owner tries to replan while the effect is still outstanding
  expect(await replan()).toMatchObject({
    kind: "rejected",
    reason: "state-conflict",
  });
  // then: the same effect can be observed and settled before revision changes
  expect(version()).toBe(before);
  expect(scope.effects.facts("launch")?.state).toBe("executing");
  expect(await complete(candidate)).toMatchObject({ kind: "recorded" });
  expect(await replan()).toMatchObject({ kind: "recorded" });
  expect(await save()).toMatchObject({ kind: "recorded" });
  expect(store.readRun(owner.runId)?.state.revision).toBe(2);
});

it("uses an approved replacement baseline and reconciles exact prior usage without resetting limits", async () => {
  // given: a prior role has finished and its usage is still unknown
  using temp = temporaryHome();
  using store = openSqliteRunner(temp.home);
  const { f, owner, scope, inventory, replan, save, complete, version } =
    await startedRole(store);
  expect(await complete(candidate)).toMatchObject({ kind: "recorded" });
  expect(await replan()).toMatchObject({ kind: "recorded" });
  expect(await save()).toMatchObject({ kind: "recorded" });
  const active = () => store.readRun(owner.runId)!.state.history.at(-1)!;
  const planRef = active().ref;
  const command = () => ({
    state: store.readRun(owner.runId)!.state,
    operator: f.operator,
    digest: f.digest,
    at: "2026-01-01T00:03:00Z",
    planRef,
  });
  expect(
    scope.recordPlanReview({
      id: "second-review",
      runId: owner.runId,
      planRef,
      author: active().plan.author,
      reviewer: "another-reviewer",
      passed: true,
    }),
  ).toBe("recorded");
  expect(
    await transitionPlan(
      {
        action: "review",
        command: {
          ...command(),
          author: active().plan.author,
          reviewer: "another-reviewer",
          findings: [],
          reviewReceiptId: "second-review",
        },
        expectedStateVersion: version(),
        eventId: "second-reviewed",
        authority: f.authority,
        reviewReceiptId: "second-review",
      },
      scope.transition,
    ),
  ).toMatchObject({ kind: "recorded" });
  const approval = { actor: f.operator, proofId: "second-approval" };
  expect(scope.recordAuthority(approval)).toBe("recorded");
  expect(
    await transitionPlan(
      {
        action: "approve",
        command: { ...command(), approvalProofId: approval.proofId },
        expectedStateVersion: version(),
        eventId: "second-approved",
        authority: approval,
      },
      scope.transition,
    ),
  ).toMatchObject({ kind: "recorded" });
  const next = { ...owner, planRef };
  const newRun = store.readRun(owner.runId)!;
  const baseline = {
    kind: "approved-baseline" as const,
    approvalId: "baseline-approval",
    completedCards: [],
  };
  const reserve = (spentUsd: string | null, started = 1) =>
    reserveStart(
      {
        ...f,
        state: command().state,
        planRef,
        expectedVersion: version(),
        started,
        spentUsd,
        attemptId: "next-attempt",
        baseline,
      },
      scope.reservations,
    );
  expect((await reserve("3")).kind).not.toBe("reserved");
  const staleDecision = {
    owner: next,
    expectedVersion: version(),
    approvalId: baseline.approvalId,
    authority: { actor: f.operator, proofId: "previous-facts-proof" },
    completedCards: [],
    prior: scope.baselineFacts(next)!,
  };
  expect(scope.recordBaselineDecision(staleDecision)).toBe("recorded");
  const externalBinding = {
    runId: owner.runId,
    planRef: owner.planRef,
    planningRevision: "1",
    sessionId: "planning-session",
    attemptId: "planning",
    role: "planning" as const,
    sourceId: "external-log",
    sourceDigest: `sha256:${"a".repeat(64)}`,
  };
  expect(store.externalUsage.authorize(externalBinding, f.authority)).toBe(
    "recorded",
  );
  expect(
    store.externalUsage.ingest(
      {
        version: 1,
        runId: owner.runId,
        planRef: owner.planRef,
        planningRevision: "1",
        sessionId: externalBinding.sessionId,
        attemptId: externalBinding.attemptId,
        role: externalBinding.role,
        sourceId: externalBinding.sourceId,
        segmentId: "planning",
        windowStart: "2026-01-01T00:00:00Z",
        windowEnd: "2026-01-01T00:01:00Z",
        observedAt: "2026-01-01T00:02:00Z",
        amountUsd: "2",
      },
      externalBinding.sourceDigest,
    ),
  ).toBe("recorded");
  expect(store.readRun(owner.runId)?.spentUsd).toBeNull();
  // when: the original result's exact observations arrive after revision changes
  expect(
    scope.roles.recordUsage({
      ...inventory,
      assignment: { ...inventory.assignment, sessionId: "wrong-session" },
    }),
  ).toBe("conflict");
  expect(scope.roles.recordUsage(inventory)).toBe("recorded");
  expect(scope.roles.recordUsage(inventory)).toBe("recorded");
  // then: the same trusted charge settles reporting and the cumulative execution guard
  const claim = {
    kind: "claim" as const,
    eventId: "role-result",
    consumer: "usage" as const,
    worker: "consumer",
    leaseId: "usage-lease",
    now: 0,
    until: 10,
  };
  expect(
    await recordDelivery(
      claim,
      store.outbox.facts(claim)!,
      store.outbox.port(claim),
    ),
  ).toMatchObject({ kind: "recorded" });
  const ack = {
    ...claim,
    kind: "finish" as const,
    now: 1,
    generation: 1,
    outcome: "acknowledged" as const,
  };
  expect(
    await recordDelivery(ack, store.outbox.facts(ack)!, store.outbox.port(ack)),
  ).toMatchObject({ kind: "recorded" });
  expect(store.outbox.usage(owner.runId)).toMatchObject([{ chargeUsd: "3" }]);
  expect(store.readRun(owner.runId)).toMatchObject({
    state: newRun.state,
    phase: newRun.phase,
    sessionsStarted: 1,
    spentUsd: "3",
  });
  expect((await reserve("3")).kind).not.toBe("reserved");
  expect(scope.approveBaseline(staleDecision)).toBe("conflict");
  expect(
    scope.approveBaseline({
      ...staleDecision,
      expectedVersion: version(),
      prior: scope.baselineFacts(next)!,
    }),
  ).toBe("conflict");
  const prior = scope.baselineFacts(next)!;
  const basis = {
    owner: next,
    expectedVersion: version(),
    approvalId: baseline.approvalId,
    completedCards: [],
    prior,
  };
  expect(
    scope.approveBaseline({
      ...basis,
      authority: { ...approval, proofId: "forged" },
    }),
  ).toBe("conflict");
  expect(
    scope.approveBaseline({
      ...basis,
      authority: approval,
      prior: { ...prior, sessionsStarted: 0 },
    }),
  ).toBe("conflict");
  expect(scope.approveBaseline({ ...basis, authority: approval })).toBe(
    "conflict",
  );
  const decision = {
    ...basis,
    authority: { actor: f.operator, proofId: "explicit-baseline-decision" },
  };
  expect(scope.approveBaseline(decision)).toBe("conflict");
  expect(
    scope.recordBaselineDecision({ ...decision, authority: f.authority }),
  ).toBe("conflict");
  expect(
    scope.recordBaselineDecision({
      ...decision,
      authority: { ...decision.authority, actor: "foreign-owner" },
    }),
  ).toBe("conflict");
  expect(scope.recordBaselineDecision({ ...decision, owner })).toBe("conflict");
  expect(
    scope.recordBaselineDecision({
      ...decision,
      prior: { ...prior, sessionsStarted: 0 },
    }),
  ).toBe("conflict");
  expect(scope.recordBaselineDecision(decision)).toBe("recorded");
  expect(
    scope.recordBaselineDecision({
      ...decision,
      approvalId: "changed-baseline",
    }),
  ).toBe("conflict");
  expect(
    scope.approveBaseline({ ...decision, completedCards: [f.cardId] }),
  ).toBe("conflict");
  expect(scope.approveBaseline(decision)).toBe("recorded");
  expect((await reserve("3", 0)).kind).not.toBe("reserved");
  expect(await reserve("3")).toMatchObject({ kind: "reserved" });
  expect(store.readRun(owner.runId)).toMatchObject({
    sessionsStarted: 2,
    spentUsd: "3",
    phase: "implementing",
  });
});

it("opens a successor only after authentic clarification of the recovered question", async () => {
  using temp = temporaryHome();
  using store = openSqliteRunner(temp.home);
  const {
    f,
    owner,
    scope,
    worktree,
    assignment,
    inventory,
    version,
    complete,
  } = await startedRole(store);
  const question = {
    id: "question",
    generation: 1,
    text: "Policy?",
    consequence: "Paused",
    recommendation: "Clarify",
    affectedIds: [f.cardId],
  };
  expect(await complete({ kind: "blocker", question })).toMatchObject({
    kind: "recorded",
  });
  expect(scope.roles.recordUsage(inventory)).toBe("recorded");
  const at = "2026-01-01T00:02:00Z";
  const common = {
    state: f.state,
    digest: f.digest,
    planRef: f.planRef,
    operator: f.operator,
    authority: f.authority,
  };
  expect(
    await askExecutionQuestion(
      {
        ...common,
        expectedVersion: version(),
        observedHead: f.observedHead,
        links: [],
        attemptId: assignment.attemptId,
        claimId: worktree.claimId,
        claimGeneration: 1,
        questionId: question.id,
        generation: 1,
        priorGeneration: 0,
        affectedIds: question.affectedIds,
        questionText: question.text,
        consequence: question.consequence,
        recommendation: question.recommendation,
        existingOpen: false,
        eventId: "question-asked",
        at,
      },
      scope.questions.ask,
    ),
  ).toMatchObject({ kind: "asked" });
  const claim = {
    id: worktree.claimId,
    generation: 1,
    cardId: f.cardId,
    path: worktree.path,
    head: worktree.head,
    attemptId: assignment.attemptId,
  };
  expect(
    await recoverBlockedClaim(
      {
        ...common,
        expectedVersion: version(),
        observedHead: f.observedHead,
        links: [],
        claim,
        observedClaim: claim,
        role: "implementer",
        workerStatus: "verified-stopped",
        question,
        marker: {
          claimId: worktree.claimId,
          claimGeneration: 1,
          attemptId: assignment.attemptId,
          questionId: question.id,
          questionGeneration: 1,
        },
        questionRecorded: true,
        eventId: "claim-recovered",
      },
      scope.questions.recover,
    ),
  ).toMatchObject({ kind: "recovered" });
  const reserveSuccessor = () =>
    reserveStart(
      {
        ...f,
        expectedVersion: version(),
        started: 1,
        spentUsd: "3",
        attemptId: "successor",
        stepGeneration: 2,
        previousAttemptId: assignment.attemptId,
      },
      scope.reservations,
    );
  expect((await reserveSuccessor()).kind).not.toBe("reserved");
  expect(
    await answerExecutionQuestion(
      {
        ...common,
        expectedVersion: version(),
        observedHead: f.observedHead,
        links: [],
        workerEffects: [],
        question: scope.questions.pending(owner)[0],
        generation: 1,
        answer: "Use the simple policy",
        answerKind: "clarification",
        eventId: "answered",
        at,
      },
      scope.questions.answer,
    ),
  ).toMatchObject({ kind: "answered" });
  expect(scope.questions.pending(owner)).toEqual([]);
  expect(
    await reserveStart(
      {
        ...f,
        expectedVersion: version(),
        started: 1,
        spentUsd: "3",
        attemptId: "successor",
        stepGeneration: 2,
        previousAttemptId: assignment.attemptId,
      },
      scope.reservations,
    ),
  ).toMatchObject({ kind: "reserved" });
});
