import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { transitionPlan } from "../../../src/domain/plans/transition.js";
import { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import { fixture } from "../../unit/delivery/fixtures.js";

export function temporaryHome() {
  const root = mkdtempSync(join(tmpdir(), "runner-ledger-"));
  return {
    root,
    home: join(root, "runner"),
    [Symbol.dispose]: () => rmSync(root, { recursive: true, force: true }),
  };
}

export async function approvedRun(store: ReturnType<typeof openSqliteRunner>) {
  const f = fixture();
  const active = f.state.history[0]!;
  const initial = { ...f.state, revision: 0, history: [], questions: [] };
  expect(store.registerRun(initial)).toBe("recorded");
  const fence = store.claimSupervisor(initial.runId, null)!;
  const scope = store.run(fence);
  expect(scope.recordAuthority(f.authority)).toBe("recorded");
  expect(
    scope.recordAuthority({ actor: initial.owner, proofId: "approval" }),
  ).toBe("recorded");
  const common = {
    operator: f.operator,
    digest: f.digest,
    at: "2026-01-01T00:01:00Z",
  };
  expect(
    await transitionPlan(
      {
        action: "save",
        expectedStateVersion: 0,
        eventId: "plan-saved",
        authority: f.authority,
        command: {
          ...common,
          at: active.savedAt,
          state: initial,
          profile: active.profile,
          plan: active.plan,
        },
      },
      scope.transition,
    ),
  ).toMatchObject({ kind: "recorded" });
  expect(
    scope.recordPlanReview({
      id: "plan-review",
      runId: initial.runId,
      planRef: f.planRef,
      author: active.plan.author,
      reviewer: active.review!.reviewer,
      passed: true,
    }),
  ).toBe("recorded");
  expect(
    await transitionPlan(
      {
        action: "review",
        expectedStateVersion: 1,
        eventId: "plan-reviewed",
        authority: f.authority,
        reviewReceiptId: "plan-review",
        command: {
          ...common,
          state: store.readRun(initial.runId)!.state,
          author: active.plan.author,
          reviewer: active.review!.reviewer,
          planRef: f.planRef,
          findings: [],
          reviewReceiptId: "plan-review",
        },
      },
      scope.transition,
    ),
  ).toMatchObject({ kind: "recorded" });
  expect(
    await transitionPlan(
      {
        action: "approve",
        expectedStateVersion: 2,
        eventId: "plan-approved",
        authority: { actor: initial.owner, proofId: "approval" },
        command: {
          ...common,
          state: store.readRun(initial.runId)!.state,
          planRef: f.planRef,
          approvalProofId: "approval",
        },
      },
      scope.transition,
    ),
  ).toMatchObject({ kind: "recorded" });
  const owner = {
    runId: initial.runId,
    repository: initial.repository,
    planRef: f.planRef,
  };
  return { f, active, owner, initial, fence, scope };
}
