import { vi } from "vitest";
import type { DeliveryReservationPort } from "../../../src/domain/delivery/authorization.js";
import type { ClaimPort } from "../../../src/domain/delivery/claim.js";
import type { JvmCardProof } from "../../../src/domain/delivery/links.js";
import { savePlan } from "../../../src/domain/plans/lifecycle.js";
import { approvedJvmPlan, jvmPlanTime } from "../../fixtures/jvm-approval.js";
import { jvmCheckFixture } from "../../fixtures/jvm-contracts.js";
import { readyStep, scheduling } from "./fixtures.js";
import { jvmChainFixture } from "./jvm-links-fixture.js";

export function jvmClaimFixture(
  approval = approvedJvmPlan(),
  next?: { cardId: string; head: string },
) {
  const { state, digest, operator, planRef } = approval.command;
  const { runId } = state;
  const active = state.history.at(-1)!;
  const cardId = next?.cardId ?? active.plan.cards[0]!.id;
  const head = next?.head ?? active.head;
  const version = approval.context.expectedStateVersion;
  const attemptId = "worker-attempt";
  const claimId = "worker-claim";
  const path = "/workers/claimed";
  const base = {
    state,
    digest,
    operator,
    authority: approval.authority,
    planRef,
    observedHead: head,
    links: [],
    cardId,
    attemptId,
    uncertain: false,
  };
  const request = {
    ...base,
    expectedVersion: version,
    phase: "implementing",
    stepGeneration: 1,
    previousAttemptId: null,
    started: 0,
    spentUsd: "0",
    baseline: { kind: "none" },
    workerEffects: [],
    blockedCards: [],
    activeCards: [],
  };
  const registration = {
    ...base,
    expectedVersion: version + 1,
    claimId,
    generation: 1,
    observedGeneration: 1,
    path,
    observedPath: path,
    phase: "pending",
  };
  const reservation = {
    runId,
    planRef,
    cardId,
    attemptId,
    role: "implementer",
    scope: "card",
    step: "implementer",
    status: "pending",
    claimId,
    generation: registration.generation,
    path,
    head,
  };
  const task = {
    runId,
    planRef,
    version,
    head,
    repository: active.profile.target.repository,
    ref: active.profile.target.branch,
    clean: true,
  };
  const claimTask = { ...task, version: registration.expectedVersion };
  const claimApproval = {
    ...approval.currentApproval,
    facts: {
      ...approval.currentApproval.facts,
      review: {
        ...approval.currentApproval.facts.review,
        stateVersion: registration.expectedVersion,
      },
    },
  };
  return {
    approval,
    active,
    request,
    registration,
    reservation,
    task,
    claimTask,
    claimApproval,
    reservePort: {
      readCurrentApproval: vi.fn(approval.context.readCurrentApproval),
      jvmTaskHead: vi.fn(() => task),
      activeEffects: () => [],
      schedule: () => scheduling(),
      step: vi.fn(readyStep()),
      apply: vi.fn<DeliveryReservationPort["apply"]>(async () => ({
        kind: "recorded",
      })),
    },
    claimPort: {
      readCurrentApproval: vi.fn(() => claimApproval),
      jvmTaskHead: vi.fn(() => claimTask),
      workerReservation: vi.fn(() => reservation),
      currentJvmWorkerReservation: vi.fn(() => ({
        version: registration.expectedVersion,
        reservation,
      })),
      apply: vi.fn<ClaimPort["apply"]>(async () => ({ kind: "recorded" })),
    },
  };
}

export function jvmClaimHistoryFixture() {
  const earlier = jvmChainFixture();
  const { command, active, link, historicalFacts, integrationRecord } = earlier;
  const { state, operator, digest } = command;
  const { profile, plan } = active;
  const next = { id: "card-2", allowedFiles: ["src/**"] };
  const saved = savePlan({
    operator,
    digest,
    at: jvmPlanTime(0),
    state: { ...state, revision: 0, history: [] },
    profile: {
      ...profile,
      cards: [...profile.cards, next],
      checks: [
        ...profile.checks,
        { ...jvmCheckFixture(), recipeId: "next-check", cardId: next.id },
      ],
    },
    plan: {
      ...plan,
      cards: [
        ...plan.cards,
        {
          ...next,
          outcome: "Migrate the dependent card",
          dependsOn: [link.cardId],
        },
      ],
    },
  });
  if (saved.kind !== "saved") throw Error("No two-card JVM plan");
  const approval = approvedJvmPlan(saved.state);
  const f = jvmClaimFixture(approval, { cardId: next.id, head: link.commit });
  const { planRef } = approval.command;
  const review = { ...link.review, planRef };
  const checkReceipts = link.checkReceipts.map((receipt) => ({
    ...receipt,
    planRef,
  }));
  const completed = { ...link, planRef, review, checkReceipts };
  const intent = { ...integrationRecord.intent, planRef };
  const current = {
    ...integrationRecord,
    link: completed,
    intent,
    codeReview: { ...integrationRecord.codeReview, review, checkReceipts },
    contributors: integrationRecord.contributors.map((author) => ({
      ...author,
      planRef,
    })),
  };
  const build = { ...historicalFacts.git.build, planRef };
  const proof = {
    intent,
    git: { ...historicalFacts.git, build },
    reviewedSubject: {
      ...historicalFacts.reviewedSubject,
      planRef,
      jvmBuild: build,
      checkReceipts,
    },
    checks: historicalFacts.checks.map((check) => ({
      ...check,
      jvmBuild: build,
      receipt: { ...check.receipt, planRef },
    })),
  } satisfies JvmCardProof;
  return {
    ...f,
    request: { ...f.request, links: [completed] },
    registration: { ...f.registration, links: [completed] },
    integration: (id: string) => (id === completed.id ? current : null),
    proof,
  };
}
