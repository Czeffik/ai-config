import { expect, it } from "vitest";
import { transitionPlan } from "../../../src/domain/plans/transition.js";
import { reserveFakeNotification } from "../../../src/domain/delivery/notifications.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import { approvedRun, temporaryHome } from "./fixtures.js";

it("gives a reused question and drain separate notification history on the next plan", async () => {
  // given: a first approved revision with a delivered question
  using temp = temporaryHome();
  using store = openSqliteRunner(temp.home);
  using seed = openStorage(temp.home);
  const { f, active, owner, scope } = await approvedRun(store);
  const run = () => store.readRun(owner.runId)!;
  const q = {
    id: "question",
    generation: 1,
    affectedCards: [f.cardId],
    text: "Confirm policy",
    askedAt: "2026-01-01T00:02:00Z",
    answer: null,
  };
  const addQuestion = (ref: string) =>
    seed.write((tx) =>
      tx.insert("execution-question", [owner.runId, ref, q.id, 1], q),
    );
  const view = (open: boolean) => ({
    id: q.id,
    generation: 1,
    text: q.text,
    open,
  });
  const notice = () => ({
    state: run().state,
    planRef: run().state.history.at(-1)!.ref,
    digest: f.digest,
    operator: f.operator,
    authority: f.authority,
    expectedVersion: run().version,
    question: view(true),
    generation: 1,
    eventId: "notify",
    drainId: "drain",
    attemptId: "notify-attempt",
    priorDrains: [],
    attempts: [],
  });
  expect(addQuestion(owner.planRef)).toBe("recorded");
  expect(
    await reserveFakeNotification(notice(), scope.questions.notifications),
  ).toMatchObject({ kind: "reserved" });
  expect(scope.questions.receiveFake(owner, view(true), "notify-attempt")).toBe(
    "recorded",
  );
  // when: the owner approves a new revision that uses the same local question and drain IDs
  const common = {
    digest: f.digest,
    operator: f.operator,
    at: "2026-01-01T00:03:00Z",
  };
  const plan = (
    action: string,
    command: object,
    reviewReceiptId?: string,
    proof = f.authority,
  ) =>
    transitionPlan(
      {
        action,
        command: { state: run().state, ...common, ...command },
        expectedStateVersion: run().version,
        eventId: `second-${action}`,
        authority: proof,
        ...(reviewReceiptId ? { reviewReceiptId } : {}),
      },
      scope.transition,
    );
  expect(
    await plan("replan", {
      planRef: owner.planRef,
      reason: "Update requirements",
    }),
  ).toMatchObject({ kind: "recorded" });
  expect(
    await plan("save", { profile: active.profile, plan: active.plan }),
  ).toMatchObject({ kind: "recorded" });
  const planRef = run().state.history.at(-1)!.ref;
  expect(
    scope.recordPlanReview({
      id: "new-review",
      runId: owner.runId,
      planRef,
      author: active.plan.author,
      reviewer: "another-reviewer",
      passed: true,
    }),
  ).toBe("recorded");
  expect(
    await plan(
      "review",
      {
        planRef,
        author: active.plan.author,
        reviewer: "another-reviewer",
        findings: [],
        reviewReceiptId: "new-review",
      },
      "new-review",
    ),
  ).toMatchObject({ kind: "recorded" });
  const approval = { actor: f.operator, proofId: "new-approval" };
  expect(scope.recordAuthority(approval)).toBe("recorded");
  expect(
    await plan(
      "approve",
      { planRef, approvalProofId: approval.proofId },
      undefined,
      approval,
    ),
  ).toMatchObject({ kind: "recorded" });
  expect(addQuestion(planRef)).toBe("recorded");
  // then: the new delivery starts empty and can preserve its own receipt
  expect(
    scope.questions.notifications.fakeDelivery?.(owner.runId, q.id, 1),
  ).toBeNull();
  expect(
    await reserveFakeNotification(notice(), scope.questions.notifications),
  ).toMatchObject({ kind: "reserved" });
  expect(
    scope.questions.receiveFake(
      { ...owner, planRef },
      view(true),
      "notify-attempt",
    ),
  ).toBe("recorded");
  expect(
    scope.questions.notifications.fakeDelivery?.(owner.runId, q.id, 1),
  ).toMatchObject({ planRef });
  expect(
    scope.questions.notificationHistory(owner, q.id, 1).delivery,
  ).toMatchObject({ planRef: owner.planRef });
});
