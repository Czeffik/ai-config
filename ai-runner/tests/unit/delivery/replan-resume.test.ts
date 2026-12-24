import { readyStep, scheduling } from "./fixtures.js";
import { expect, it } from "vitest";
import {
  approvePlan,
  reviewPlan,
  savePlan,
} from "../../../src/domain/plans/lifecycle.js";
import { answerAndReplan } from "../../../src/domain/delivery/answers.js";
import {
  reserveAuthorized,
  type DeliveryReservationPort,
} from "../../../src/domain/delivery/authorization.js";
import { digest, integrationLookup, workflowFixture } from "./fixtures.js";
it("resumes remaining work once after a newly approved baseline without reusing old receipts", async () => {
  const { profile, approved, input, planRef, c, a, ha } = workflowFixture();
  const integration = integrationLookup(c, a).integration;
  const replanned: import("../../../src/domain/delivery/answers.js").ExecutionAnswerIntent[] =
    [];
  const answer = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: 1,
    observedHead: ha,
    links: [c, a],
    workerEffects: [],
    eventId: "changed",
    question: {
      id: "q",
      generation: 1,
      affectedCards: ["B"],
      text: "New requirement?",
      askedAt: "2026-01-01T00:01:00Z",
      answer: null,
    },
    generation: 1,
    answer: "change B",
    answerKind: "requirement-change",
    at: "2026-01-01T00:02:00Z",
  };
  expect(
    (
      await answerAndReplan(answer, {
        recordedAnswer: () => null,
        integration,
        apply: async (intent) => {
          replanned.push(intent);
          return { kind: "recorded" };
        },
      })
    ).kind,
  ).toBe("answered");
  const changed = replanned[0];
  if (!changed) throw Error("missing replan");
  const nextProfile = {
    ...profile,
    cards: profile.cards.filter((card) => card.id === "B"),
    checks: profile.checks.filter(
      (check) => check.scope === "stage" || check.cardId === "B",
    ),
  };
  const saved = savePlan({
    state: changed.state,
    digest,
    operator: "operator-1",
    at: "2026-01-01T00:03:00Z",
    profile: nextProfile,
    plan: {
      author: "author",
      goal: "finish B",
      constraints: [],
      acceptance: ["done"],
      cards: [
        { id: "B", outcome: "done", dependsOn: [], allowedFiles: ["src/**"] },
      ],
    },
  });
  if (saved.kind !== "saved") throw Error("save replacement");
  const nextRef = saved.state.history[1]!.ref;
  const reviewed = reviewPlan({
    state: saved.state,
    digest,
    planRef: nextRef,
    operator: "operator-1",
    at: "2026-01-01T00:04:00Z",
    author: "author",
    reviewer: "reviewer",
    findings: [],
    reviewReceiptId: "replacement-review",
  });
  if (reviewed.kind !== "reviewed") throw Error("review replacement");
  const next = approvePlan({
    state: reviewed.state,
    digest,
    planRef: nextRef,
    operator: "operator-1",
    at: "2026-01-01T00:05:00Z",
    approvalProofId: "replacement-approval",
  });
  if (next.kind !== "approved") throw Error("approve replacement");
  let version = 4,
    reserved = false;
  const port: DeliveryReservationPort = {
    activeEffects: () => [],
    schedule: () => scheduling(),
    step: readyStep(),
    apply: async (intent) => {
      if (
        intent.expectedVersion !== version ||
        reserved ||
        intent.baseline.kind !== "approved-baseline" ||
        intent.baseline.approvalId !== "baseline-approval" ||
        intent.baseline.completedCards.join(",") !== "C,A" ||
        intent.links.length !== 0 ||
        intent.observedHead !== ha
      )
        return { kind: "conflict" };
      reserved = true;
      version++;
      return { kind: "recorded" };
    },
  };
  const command = {
    ...input,
    state: next.state,
    planRef: nextRef,
    expectedVersion: 4,
    observedHead: ha,
    links: [],
    cardId: "B",
    attemptId: "B-after-replan",
    started: 7,
    baseline: {
      kind: "approved-baseline",
      approvalId: "baseline-approval",
      completedCards: ["C", "A"],
    },
  };
  expect(
    (
      await reserveAuthorized(
        { ...command, baseline: { kind: "unresolved" } },
        port,
      )
    ).kind,
  ).toBe("paused");
  expect(
    (
      await reserveAuthorized(
        { ...command, baseline: { ...command.baseline, approvalId: "forged" } },
        port,
      )
    ).kind,
  ).toBe("rejected");
  expect((await reserveAuthorized(command, port)).kind).toBe("reserved");
  expect((await reserveAuthorized(command, port)).kind).toBe("rejected");
});
