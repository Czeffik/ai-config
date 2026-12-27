import { expect, it } from "vitest";
import {
  privateReport,
  serializePrivateReport,
  type ReportSnapshot,
} from "../../../src/interfaces/reports/private-report.js";
import { reportKey } from "../../fixtures/observability/accounting.js";
import {
  group,
  owner,
  reportLedger,
} from "../../fixtures/observability/review-dispositions.js";
import { temporaryHome } from "../sqlite/fixtures.js";

const original = "a".repeat(40);
const second = "b".repeat(40);
const latest = "c".repeat(40);
const reused = "shared-local-id";
const firstIds = ["first-blocker", "duplicate-report"];
const decisions = (ids: readonly string[], reopened?: string) =>
  ids.map((id) => ({
    id,
    decision: id === reopened ? ("reopened" as const) : ("resolved" as const),
    evidence: "independent check",
  }));
const responses = (ids: readonly string[]) =>
  ids.map((id) => ({ id, decision: "fixed" as const, evidence: "patch" }));
const selection = { kind: "run", runId: owner.runId };
const report = (snapshot: ReportSnapshot, select: unknown = selection) =>
  privateReport(select, { read: async () => snapshot }, reportKey);

it("binds a grouped review finding to its own rechecks across a failed correction retry", async () => {
  // given: an advisory ID is reused for a separate blocker in the next independent review
  using temp = temporaryHome();
  const { intermediate, final } = reportLedger(temp.home, (f) => {
    const first = f.review("review-one", original, [
      group(firstIds),
      group([reused], "nice-to-have"),
    ]);
    const c1 = f.correct(
      {
        attemptId: "correction-one",
        originalTree: original,
        sourceReceiptId: first.reviewId!,
        sourceFindingIds: firstIds,
        requiredFindingIds: firstIds,
        recheckId: "recheck-one",
      },
      second,
    );
    const next = f.review(
      "review-two",
      second,
      [group([reused], "should-fix")],
      c1,
    );
    f.outcome(
      c1,
      next,
      {
        correctionId: "recheck-one",
        worker: c1.actor,
        tree: second,
        responses: responses(firstIds),
        recheck: {
          reviewer: next.actor,
          tree: second,
          findings: decisions(firstIds, "duplicate-report"),
        },
      },
      "blocked",
    );
    const required = [...firstIds, reused];
    f.correct(
      {
        attemptId: "correction-two",
        originalTree: second,
        sourceReceiptId: next.reviewId!,
        sourceFindingIds: [reused],
        requiredFindingIds: required,
        recheckId: "recheck-two",
      },
      null,
    );
    const intermediate = f.read();
    const c3 = f.correct(
      {
        attemptId: "correction-three",
        originalTree: second,
        sourceReceiptId: next.reviewId!,
        sourceFindingIds: [reused],
        requiredFindingIds: required,
        recheckId: "recheck-three",
      },
      latest,
    );
    const completed = f.review("review-three", latest, [], c3);
    f.outcome(
      c3,
      completed,
      {
        correctionId: "recheck-three",
        worker: c3.actor,
        tree: latest,
        responses: responses(required),
        recheck: {
          reviewer: completed.actor,
          tree: latest,
          findings: decisions(required),
        },
      },
      "passed",
    );
    return { intermediate, final: f.read() };
  });

  // when: the owner reads the interrupted and completed reports
  const stopped = await report(intermediate);
  const completed = await report(final);
  if (stopped.kind !== "reported" || completed.kind !== "reported")
    throw Error("No private report");

  // then: a reopened duplicate is credited once and the failed retry supplies no evidence
  expect(stopped.reviews[0]).toMatchObject({
    dispositions: [
      { decision: "reopened", evidence: expect.any(String) },
      { decision: "reported", evidence: null },
    ],
    confirmed: [expect.any(String)],
  });
  expect(stopped.reviews[1]).toMatchObject({
    dispositions: [{ decision: "reported", evidence: null }],
    confirmed: [],
  });

  // and: the successful retry resolves both source obligations while the original advisory stays reported
  const [first, next, passing] = completed.reviews;
  const [blocker, advisory] = first!.dispositions!;
  const [newBlocker] = next!.dispositions!;
  expect(blocker).toMatchObject({
    decision: "resolved",
    evidence: expect.any(String),
  });
  expect(blocker!.evidence).not.toBe(
    stopped.reviews[0]!.dispositions![0]!.evidence,
  );
  expect(advisory).toMatchObject({ decision: "reported", evidence: null });
  expect(newBlocker).toMatchObject({
    decision: "resolved",
    evidence: blocker!.evidence,
  });
  expect(first!.confirmed).toEqual([blocker!.finding]);
  expect(next!.confirmed).toEqual([newBlocker!.finding]);
  expect(passing!.reviewOutcome).toBe("passed");
  expect(advisory!.finding).not.toBe(newBlocker!.finding);

  // and: the review alias is stable in a narrower read and the private JSON export
  const session = await report(final, {
    kind: "session",
    runId: owner.runId,
    sessionId: "session-review-two",
  });
  expect(session).toMatchObject({ reviews: [next] });
  const exported = serializePrivateReport(completed);
  expect(JSON.parse(exported).reviews).toEqual(completed.reviews);
  expect(exported).not.toMatch(/shared-local-id|receipt-review|recheck-three/);
});

it("does not give a new blocking finding a preceding review's reused-ID recheck", async () => {
  // given: a later blocker repeats a live blocking ID so no second correction was authorized
  using temp = temporaryHome();
  const snapshot = reportLedger(temp.home, (f) => {
    const first = f.review("review-one", original, [group([reused])]);
    const worker = f.correct(
      {
        attemptId: "correction-one",
        originalTree: original,
        sourceReceiptId: first.reviewId!,
        sourceFindingIds: [reused],
        requiredFindingIds: [reused],
        recheckId: "recheck-one",
      },
      second,
    );
    const next = f.review(
      "review-two",
      second,
      [group([reused], "should-fix")],
      worker,
    );
    f.outcome(
      worker,
      next,
      {
        correctionId: "recheck-one",
        worker: worker.actor,
        tree: second,
        responses: responses([reused]),
        recheck: {
          reviewer: next.actor,
          tree: second,
          findings: decisions([reused], reused),
        },
      },
      "blocked",
    );
    return f.read();
  });

  // when: the owner reads the blocked report
  const result = await report(snapshot);

  // then: only the originating receipt has a recheck disposition
  expect(result).toMatchObject({
    kind: "reported",
    reviews: [
      {
        dispositions: [{ decision: "reopened", evidence: expect.any(String) }],
        confirmed: [expect.any(String)],
      },
      {
        dispositions: [{ decision: "reported", evidence: null }],
        confirmed: [],
      },
    ],
  });
});
