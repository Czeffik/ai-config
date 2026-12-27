import { expect, it } from "vitest";
import {
  isApprovedPlan,
  planSnapshot,
} from "../../../src/domain/delivery/approval.js";
import { fixture } from "./fixtures.js";

it("approves only the latest record from the supplied plan history", () => {
  // Given an approved revision with its review and approval evidence
  const request = fixture();
  const snapshot = planSnapshot(request.state);
  if (!snapshot) throw Error("missing plan history");

  // When the same HEAD is paired with a partial record or a complete copy
  const partial = { head: request.state.head, review: {}, approval: {} };
  const copy = structuredClone(snapshot.active);

  // Then only the record that belongs to the validated history is approved
  expect(isApprovedPlan(snapshot, request)).toBe(true);
  expect(isApprovedPlan({ ...snapshot, active: partial }, request)).toBe(false);
  expect(isApprovedPlan({ ...snapshot, active: copy }, request)).toBe(false);
});
