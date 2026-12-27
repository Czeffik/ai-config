import { expect, it } from "vitest";
import {
  verifiedSyncAncestry,
  type SyncHeadReceipt,
} from "../../../src/domain/conflicts/chain.js";

it("requires a bounded, ordered sequence of task-side sync receipts from the last card", () => {
  // given: two receipts from the same approved task branch
  const owner = { runId: "run", planRef: "plan", repository: "/repo" };
  const branch = "refs/heads/task";
  const card = "a".repeat(40);
  const first: SyncHeadReceipt = {
    id: "first-sync",
    reservationId: "first-writer",
    recordedVersion: 8,
    owner,
    taskRef: branch,
    head: "b".repeat(40),
    candidate: "c".repeat(40),
    parents: [card, "d".repeat(40)],
    previewId: "preview",
    targetPinId: "first-pin",
    checkReceiptIds: ["first-check-receipt"],
    reviewId: "first-review",
    reviewAttemptId: "first-review-attempt",
    checkAttemptIds: ["first-check"],
  };
  const second: SyncHeadReceipt = {
    ...first,
    id: "second-sync",
    reservationId: "second-writer",
    recordedVersion: 20,
    head: "e".repeat(40),
    parents: [first.head, "f".repeat(40)],
    targetPinId: "second-pin",
  };
  const provesHead = (receipts: readonly SyncHeadReceipt[], limit = 2) =>
    verifiedSyncAncestry(owner, branch, card, second.head, limit, receipts);

  // when: proving the new task head from the card and the recorded first parents
  // then: only the ordered sequence within the bound establishes the current head
  expect(provesHead([first, second])).toBe(true);
  expect(provesHead([second])).toBe(false);
  expect(provesHead([second, first])).toBe(false);
  expect(provesHead([first, second], 1)).toBe(false);
  expect(
    provesHead([first, { ...second, owner: { ...owner, planRef: "another" } }]),
  ).toBe(false);
  expect(
    provesHead([first, { ...second, parents: [card, second.parents[1]] }]),
  ).toBe(false);
});
