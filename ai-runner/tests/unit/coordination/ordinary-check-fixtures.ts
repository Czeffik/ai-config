import type { OrdinaryTargetObservation } from "../../../src/domain/coordination/ordinary-checks.js";
import type {
  OrdinaryCheckExecution,
  OrdinaryCheckIntent,
  OrdinaryCheckLookup,
  OrdinaryCheckRecord,
  OrdinaryCheckSubject,
  OrdinaryRetryDecision,
  OrdinaryRun,
  OrdinaryCheckGate,
  OrdinaryCheckCompletion,
} from "../../../src/domain/coordination/ordinary-checks.js";
import {
  decideEffect,
  recordEffect,
  refEffectHold,
  type EffectIntent,
  type EffectReservation,
  type EffectSlot,
} from "../../../src/domain/coordination/effects.js";
import { same } from "../../../src/domain/coordination/identity.js";
import {
  approvePlan,
  reviewPlan,
  savePlan,
} from "../../../src/domain/plans/lifecycle.js";
import { deliveryLink } from "../../../src/domain/delivery/links.js";
import { machineReceipt } from "../../../src/domain/evidence.js";
import {
  contributorLookup,
  integrationLookup,
  workerRecord,
  workflowFixture,
} from "../delivery/fixtures.js";

export function fixture(
  scope: "card" | "stage",
  extraRecipe = false,
  syncOptIn = false,
) {
  const prior = workflowFixture();
  const active = prior.approved.state.history[0]!;
  const common = {
    digest: prior.input.digest,
    operator: prior.input.operator,
    at: "2026-01-01T00:00:00Z",
  };
  const saved = savePlan({
    ...common,
    state: { ...prior.approved.state, revision: 0, history: [], questions: [] },
    profile: {
      ...prior.profile,
      checks: extraRecipe
        ? [
            ...prior.profile.checks,
            {
              ...prior.profile.checks.find((entry) => entry.scope === "stage")!,
              recipeId: "stage-extra",
            },
          ]
        : prior.profile.checks,
      sync: syncOptIn
        ? prior.profile.sync
        : { policy: "none", conflictRole: "implementer" },
    },
    plan: active.plan,
  });
  if (saved.kind !== "saved") throw Error("save");
  const planRef = saved.state.history[0]!.ref;
  const reviewed = reviewPlan({
    ...common,
    state: saved.state,
    planRef,
    author: active.plan.author,
    reviewer: "plan reviewer",
    findings: [],
    reviewReceiptId: "plan-review",
  });
  if (reviewed.kind !== "reviewed") throw Error("review");
  const approved = approvePlan({
    ...common,
    state: reviewed.state,
    planRef,
    approvalProofId: "approval",
  });
  if (approved.kind !== "approved") throw Error("approval");
  const link = (entry: typeof prior.a) => ({
    ...entry,
    planRef,
    review: { ...entry.review, planRef },
    checkReceipts: entry.checkReceipts.map((receipt) => ({
      ...receipt,
      planRef,
    })),
  });
  const a = link(prior.a);
  const c = link(prior.c);
  const b = link(prior.link("B", prior.ha, "e".repeat(40)));
  const head = scope === "card" ? prior.ha : b.commit;
  const tree = b.candidate;
  const owner = {
    runId: "run",
    repository: approved.state.repository,
    planRef,
  };
  const claim =
    scope === "card" ? workerRecord(planRef, "B", "impl-B", head) : null;
  const subject: OrdinaryCheckSubject = {
    owner,
    sourceId: "source",
    generation: 5,
    head,
    tree,
    ref: claim ? "worker-B" : prior.profile.target.branch,
    ...(claim
      ? {
          phase: "ordinary-card" as const,
          origin: {
            cardId: claim.cardId,
            attemptId: claim.attemptId,
            claimId: claim.claimId,
            generation: claim.generation,
            path: claim.path,
            worker: "worker-B",
          },
        }
      : { phase: "ordinary-stage" as const, origin: null }),
    clean: !claim,
  };
  const authority = prior.input.authority;
  let run: OrdinaryRun = {
    state: approved.state,
    version: 10,
    subject,
    phase: "implementing",
    links: (scope === "card" ? [c, a] : [c, a, b]).map((entry) =>
      deliveryLink.parse(entry),
    ),
    liveRole: "none",
    refEffect: null,
    checkerEffect: null,
    target: null,
    workerEffects: [],
    blockedCards: [],
    corrections: [],
  };
  const events: string[] = [];
  let gate: OrdinaryCheckGate | null = null;
  let execution: OrdinaryCheckExecution | null = null;
  let decision: OrdinaryRetryDecision | null = null;
  let stopped: "stopped" | "running" | "uncertain" = "stopped";
  let workerClaim = claim;
  let interrupt = false;
  const attempts = new Map<string, OrdinaryCheckIntent["attempt"]>();
  const records = new Map<string, OrdinaryCheckRecord>();
  const slots = new Map<string, EffectSlot>();
  const started = new Map<string, number>();
  let syncFacts: Pick<
    NonNullable<Parameters<typeof decideEffect>[1]>,
    "sync" | "stageCheckGate"
  > = {};
  const observations = new Map<
    string,
    Parameters<typeof decideEffect>[0]["observation"]
  >();
  function effectFacts(id: string) {
    const slot = slots.get(id)!;
    const authority = {
      owner,
      reservationId: id,
      executor: "executor",
      leaseId: "lease",
      until: 10,
    };
    return {
      version: run.version,
      reservation: slot.reservation,
      state: slot.state,
      slot,
      authority,
      observation: observations.get(id) ?? null,
      ordinaryCheck: { run, gate },
      checkerHold: run.checkerEffect,
      refHold: run.refEffect,
      ...(slot.reservation.target.kind === "sync" ? syncFacts : {}),
      ...(slot.reservation.target.kind === "ordinary-check" && gate
        ? { ordinaryChecker: { run, gate } }
        : {}),
    };
  }
  async function applyEffect(intent: EffectIntent) {
    const { reservation } = intent.expected;
    if (!same(effectFacts(reservation.id), intent.expected))
      return "conflict" as const;
    slots.set(reservation.id, {
      reservation,
      state: intent.next,
      ...(intent.effectGeneration === undefined
        ? {}
        : { generation: intent.effectGeneration }),
    });
    if (intent.nextCheckerGate) gate = intent.nextCheckerGate;
    run = {
      ...run,
      version: run.version + 1,
      refEffect: intent.refHold ?? run.refEffect,
      checkerEffect:
        intent.checkerHold === undefined
          ? run.checkerEffect
          : intent.checkerHold,
    };
    if (intent.disposition === "start")
      started.set(reservation.id, run.version);
    return "recorded" as const;
  }
  const effectPort = { apply: applyEffect };
  function startCommand(id: string) {
    const current = effectFacts(id);
    return {
      kind: "start" as const,
      expectedVersion: current.version,
      reservation: current.reservation,
      authority: current.authority,
      now: 1,
      observation: null,
    };
  }
  const lookup = {
    ...integrationLookup(c, a, b),
    ordinaryRun: () => run,
    authority: () => authority,
    ordinaryCheckGate: () => gate,
    ordinaryCheckAttempt: (id: string) => attempts.get(id) ?? null,
    ordinaryCheckRecord: (id: string) => records.get(id) ?? null,
    ordinaryCheckerStart: (id: string) => {
      const row = slots.get(id);
      const startedVersion = started.get(id);
      return row &&
        row.generation !== undefined &&
        startedVersion !== undefined &&
        row.reservation.target.kind === "ordinary-check" &&
        (row.state === "executing" || row.state === "uncertain")
        ? {
            attempt: row.reservation.target.attempt,
            startedVersion,
            generation: row.generation,
            state: row.state,
          }
        : null;
    },
    ordinaryExecution: () => execution,
    retryDecision: () => decision,
    workerReservation: () => workerClaim,
    workerCompletion: () =>
      claim && {
        runId: owner.runId,
        planRef,
        cardId: claim.cardId,
        attemptId: claim.attemptId,
        claimId: claim.claimId,
        generation: claim.generation,
        kind: "role-completion",
        outcome: "completed",
        candidate: tree,
        ref: subject.ref,
        worker: "worker-B",
      },
    workerExit: () =>
      subject.origin && {
        status: stopped,
        owner,
        origin: subject.origin,
        sourceId: subject.sourceId,
        head: subject.head,
        tree: subject.tree,
        ref: subject.ref,
        observedVersion: 5,
      },
  } satisfies OrdinaryCheckLookup;
  const port = {
    ...lookup,
    contributors: contributorLookup(planRef, ["A", "B", "C"]),
    async reserve(intent: OrdinaryCheckIntent) {
      if (
        !same(run, intent.expected.run) ||
        !same(gate, intent.expected.gate) ||
        attempts.has(intent.attempt.id) ||
        events.includes(intent.eventId)
      )
        return "conflict" as const;
      attempts.set(intent.attempt.id, intent.attempt);
      slots.set(intent.effect.id, {
        reservation: intent.effect,
        state: "reserved",
        generation: intent.attempt.reservedVersion,
      });
      gate = intent.next;
      run = { ...run, version: run.version + 1 };
      events.push(intent.eventId);
      return "recorded" as const;
    },
    async record(intent: OrdinaryCheckCompletion) {
      const row = intent.record;
      if (
        interrupt ||
        !same(run, intent.expected.run) ||
        !same(gate, intent.expected.gate) ||
        !same(execution, row.execution) ||
        !same(intent.start, lookup.ordinaryCheckerStart(row.attempt.id)) ||
        !same(attempts.get(row.attempt.id), row.attempt) ||
        records.has(row.attempt.id) ||
        events.includes(intent.eventId) ||
        [...records.values()].some(
          (record) =>
            record.execution.id === row.execution.id ||
            record.execution.receipt.id === row.execution.receipt.id,
        )
      )
        return "conflict" as const;
      records.set(row.attempt.id, row);
      slots.set(row.attempt.id, {
        reservation: slots.get(row.attempt.id)!.reservation,
        state: "observed",
      });
      gate = intent.next;
      run = {
        ...run,
        version: run.version + 1,
        phase: intent.nextPhase,
        checkerEffect: intent.checkerHold,
        corrections:
          intent.disposition === "correction" ? ["B"] : run.corrections,
      };
      events.push(intent.eventId);
      return "recorded" as const;
    },
  };
  const recipe = approved.state.history[0]!.profile.checks.find(
    (entry) =>
      entry.scope === scope && (entry.scope !== "card" || entry.cardId === "B"),
  )!;
  function request(id: string, recipeId = recipe.recipeId) {
    return {
      owner,
      subject: run.subject,
      expectedVersion: run.version,
      recipeId,
      attemptId: id,
      eventId: `reserved-${id}`,
      authority,
      retry: null,
    };
  }
  async function observe(id: string, passed: boolean, launch = true) {
    if (launch && slots.get(id)?.state === "reserved") {
      const result = await recordEffect(
        startCommand(id),
        effectFacts(id),
        effectPort,
      );
      if (result.kind !== "started") throw Error("checker did not start");
    }
    const reserved = attempts.get(id)!;
    const recipe = reserved.recipe;
    if (recipe.name !== "npm-test") throw new Error("Expected npm fixture");
    execution = {
      id: `observed-${id}`,
      attemptId: id,
      subject: reserved.subject,
      startedVersion: started.get(id) ?? run.version,
      observedVersion: run.version,
      effectGeneration: slots.get(id)?.generation ?? run.version,
      receipt: machineReceipt.parse({
        version: 1,
        kind: "check",
        id: `receipt-${id}`,
        planRef,
        runId: owner.runId,
        recipeId: recipe.recipeId,
        attemptId: id,
        candidate: reserved.subject.tree,
        checkerDigest: prior.profile.checker.digest,
        imageId: prior.profile.checker.imageId,
        checkId: recipe.name,
        argv: recipe.argv,
        assertions: recipe.assertions,
        observedExitCode: passed ? 0 : 1,
        observedDigest: passed ? recipe.assertions[1]!.digest : null,
        passed,
        ...(scope === "card" ? { scope, cardId: "B" } : { scope }),
      }),
    };
    return {
      owner,
      attemptId: id,
      observationId: execution.id,
      expectedVersion: run.version,
      eventId: `recorded-${id}`,
    };
  }
  return {
    ...common,
    port,
    owner,
    subject,
    authority,
    events,
    attempts,
    records,
    c,
    a,
    b,
    updateRun: (update: Partial<OrdinaryRun>) => {
      run = { ...run, ...update };
    },
    request,
    observe,
    setSyncFacts: (facts: typeof syncFacts) => {
      syncFacts = facts;
    },
    targetObservation(
      pin: OrdinaryTargetObservation["pin"] = null,
      base?: string,
    ): OrdinaryTargetObservation {
      const mainTip =
        pin?.mainTip ?? approved.state.history[0]!.profile.target.mainTip;
      const taskHead = run.subject.head;
      return {
        owner,
        pin,
        observedVersion: run.version,
        branches: {
          repository: owner.repository,
          taskRef: `refs/heads/${prior.profile.target.branch}`,
          taskHead,
          mainRef: "refs/heads/main",
          mainTip,
        },
        ancestors: { taskHead, mainTip, base: base ?? mainTip },
      };
    },
    effectPort,
    effectFacts,
    startCommand,
    slots,
    setEffectObservation: (
      id: string,
      observation: Parameters<typeof decideEffect>[0]["observation"],
    ) => {
      observations.set(id, observation);
    },
    reserveEffect: (reservation: EffectReservation) => {
      const hold = refEffectHold(reservation, "reserved");
      if (reservation.expectedVersion !== run.version || !hold || run.refEffect)
        throw Error("ref slot occupied");
      slots.set(reservation.id, { reservation, state: "reserved" });
      run = { ...run, version: run.version + 1, refEffect: hold };
    },
    run: () => run,
    gate: () => gate,
    execution: () => execution!,
    changeExecution: (value: OrdinaryCheckExecution) => {
      execution = value;
    },
    setClaim: (value: typeof claim) => {
      workerClaim = value;
    },
    claim,
    setStopped: (value: typeof stopped) => {
      stopped = value;
    },
    setRetry: (value: typeof decision) => {
      decision = value;
    },
    interrupt: (value: boolean) => {
      interrupt = value;
    },
  };
}
