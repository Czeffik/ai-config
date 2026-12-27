import { vi } from "vitest";
import {
  type OrdinaryCheckAttempt,
  type OrdinaryCheckExecution,
  type OrdinaryCheckPort,
  type OrdinaryCheckRecord,
  type OrdinaryCheckSubject,
  type OrdinaryCheckerObservation,
  type OrdinaryRun,
} from "../../../src/domain/coordination/ordinary-checks.js";
import {
  checkAttemptMatchesBuild,
  type CheckGate,
} from "../../../src/domain/conflicts/checks.js";
import { same } from "../../../src/domain/coordination/identity.js";
import {
  machineReceipt,
  type JvmBuildFacts,
} from "../../../src/domain/evidence.js";
import type { CurrentDraftPlanApproval } from "../../../src/domain/plans/lifecycle.js";
import { approvedJvmPlan } from "../../fixtures/jvm-approval.js";
import { jvmReceiptFixture } from "../../fixtures/jvm-contracts.js";
import { workerRecord } from "../delivery/fixtures.js";

export function jvmOrdinaryChecks() {
  const { command, currentApproval, authority, context } = approvedJvmPlan();
  const { digest, state, planRef, head } = command;
  const owner = { runId: state.runId, repository: state.repository, planRef };
  const profile = state.history.at(-1)!.profile;
  const recipe = profile.checks.find((entry) => entry.scope === "card")!;
  const cardId = "card-1";
  const worker = {
    ...workerRecord(planRef, cardId, "worker-attempt", head),
    runId: owner.runId,
  };
  const subject: OrdinaryCheckSubject = {
    owner,
    sourceId: "worker-output",
    generation: 1,
    head,
    tree: "b".repeat(40),
    ref: "worker-card",
    clean: false,
    phase: "ordinary-card",
    origin: {
      cardId,
      attemptId: worker.attemptId,
      claimId: worker.claimId,
      generation: worker.generation,
      path: worker.path,
      worker: "worker-card",
    },
  };
  const facts: JvmBuildFacts = {
    runId: owner.runId,
    planRef,
    phase: subject.phase,
    head,
    tree: subject.tree,
    sourceId: subject.sourceId,
    generation: subject.generation,
    source: {
      kind: "verified-parent",
      revision: head,
      abbreviatedRevision: "aaaaaaa",
      revisionCount: 20,
    },
  };
  let run: OrdinaryRun = {
    state,
    subject,
    version: context.expectedStateVersion,
    phase: "implementing",
    links: [],
    liveRole: "none",
    refEffect: null,
    checkerEffect: null,
    target: null,
    workerEffects: [],
    blockedCards: [],
    corrections: [],
  };
  let gate: CheckGate<OrdinaryCheckSubject> | null = null;
  let reserved: OrdinaryCheckAttempt | null = null;
  let start: ReturnType<OrdinaryCheckPort["ordinaryCheckerStart"]> = null;
  let execution: OrdinaryCheckExecution | null = null;
  let prior: OrdinaryCheckRecord | null = null;
  const readCurrentApproval = vi.fn(
    (runId: string): CurrentDraftPlanApproval | null =>
      runId === owner.runId
        ? {
            ...currentApproval,
            facts: {
              ...currentApproval.facts,
              review: {
                ...currentApproval.facts.review,
                stateVersion: run.version,
              },
            },
          }
        : null,
  );
  const ordinaryJvmBuildFacts = vi.fn((candidate: OrdinaryCheckSubject) =>
    same(candidate, subject) ? facts : null,
  );
  const port = {
    readCurrentApproval,
    ordinaryJvmBuildFacts,
    ordinaryRun: () => run,
    authority: () => authority,
    ordinaryCheckGate: () => gate,
    ordinaryCheckAttempt: (id: string) =>
      reserved?.id === id ? reserved : null,
    ordinaryCheckRecord: (id: string) =>
      prior?.attempt.id === id ? prior : null,
    ordinaryCheckerStart: () => start,
    ordinaryExecution: () => execution,
    retryDecision: () => null,
    workerReservation: () => worker,
    workerCompletion: () => ({
      runId: owner.runId,
      planRef,
      cardId,
      attemptId: worker.attemptId,
      claimId: worker.claimId,
      generation: worker.generation,
      kind: "role-completion",
      outcome: "completed",
      candidate: subject.tree,
      ref: subject.ref,
      worker: subject.origin.worker,
    }),
    workerExit: () => ({
      status: "stopped" as const,
      owner,
      origin: subject.origin,
      sourceId: subject.sourceId,
      head,
      tree: subject.tree,
      ref: subject.ref,
      observedVersion: 1,
    }),
    reserve: vi.fn<OrdinaryCheckPort["reserve"]>(async (intent) => {
      if (
        !same(run, intent.expected.run) ||
        !same(gate, intent.expected.gate) ||
        !checkAttemptMatchesBuild(
          intent.attempt,
          ordinaryJvmBuildFacts(run.subject),
        )
      )
        return "conflict";
      gate = intent.next;
      reserved = intent.attempt;
      run = { ...run, version: intent.attempt.reservedVersion };
      return "recorded";
    }),
    record: vi.fn<OrdinaryCheckPort["record"]>(async (intent) => {
      if (
        !same(run, intent.expected.run) ||
        !same(gate, intent.expected.gate) ||
        !checkAttemptMatchesBuild(
          intent.record.attempt,
          ordinaryJvmBuildFacts(run.subject),
        )
      )
        return "conflict";
      prior = intent.record;
      gate = intent.next;
      run = {
        ...run,
        version: prior.recordedVersion,
        phase: intent.nextPhase,
        checkerEffect: null,
      };
      return "recorded";
    }),
  } satisfies OrdinaryCheckPort;
  function request() {
    return {
      owner,
      subject,
      authority,
      expectedVersion: run.version,
      recipeId: recipe.recipeId,
      attemptId: "checker-attempt",
      eventId: "reserved",
      retry: null,
    };
  }
  function observe(passed = true) {
    const attempt = reserved;
    if (!attempt) throw Error("No reserved check attempt");
    const version = run.version + 1;
    start = {
      attempt,
      startedVersion: version,
      generation: version,
      state: "executing",
    };
    run = {
      ...run,
      version,
      checkerEffect: {
        attemptId: attempt.id,
        generation: version,
        state: "executing",
      },
    };
    execution = {
      id: "observed",
      attemptId: attempt.id,
      subject,
      startedVersion: version,
      observedVersion: version,
      effectGeneration: version,
      receipt: machineReceipt.parse({
        ...jvmReceiptFixture(),
        runId: owner.runId,
        planRef,
        id: "jvm-check-receipt",
        attemptId: attempt.id,
        candidate: subject.tree,
        ...(passed
          ? {}
          : { passed: false, completion: { kind: "exited", exitCode: 1 } }),
      }),
    };
    return {
      owner,
      attemptId: attempt.id,
      observationId: execution.id,
      expectedVersion: version,
      eventId: "recorded",
    };
  }
  return {
    port,
    digest,
    owner,
    profile,
    facts,
    currentApproval,
    request,
    observe,
    subject,
    recipe,
    run: () => run,
    gate: () => gate,
    record: () => prior,
    checkerObservation(): OrdinaryCheckerObservation {
      if (!gate) throw Error("No current gate");
      return { run, gate };
    },
    updateRun(update: Partial<OrdinaryRun>) {
      run = { ...run, ...update };
    },
    updateExecution(update: Partial<OrdinaryCheckExecution>) {
      if (!execution) throw Error("No check observation");
      execution = { ...execution, ...update };
    },
  };
}
