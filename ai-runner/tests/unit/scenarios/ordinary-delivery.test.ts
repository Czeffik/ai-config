import { expect, it } from "vitest";
import { h0 } from "../delivery/fixtures.js";
import { openRun, question } from "./ordinary-delivery-fixture.js";

it("restores the open question twice and commits C, A and B through ordinary evidence before waiting on the owner", async () => {
  // given: A asks a question and its exact implementation is confirmed stopped
  let runtime = openRun();
  expect(runtime.preview()).toEqual({ kind: "claim", cardId: "A" });
  await runtime.openQuestion(await runtime.implement("A", "impl-A1", "worker"));
  expect(runtime.preview()).toEqual({ kind: "claim", cardId: "C" });
  await runtime.completeCard("C", "impl-C", "c");
  const checkpoint = structuredClone(runtime.store);
  expect(checkpoint.starts).toEqual(["impl-A1", "impl-C", "reviewer-C"]);
  expect(checkpoint.links.map(({ cardId }) => cardId)).toEqual(["C"]);
  expect(checkpoint.ask).toMatchObject({
    questionId: question.id,
    generation: 1,
  });
  expect(checkpoint.answer).toBeNull();
  expect(checkpoint.checks.get("checker-C")?.execution.receipt.passed).toBe(
    true,
  );
  expect(checkpoint.codeReviews.has("review-C")).toBe(true);
  expect(checkpoint.slots.get("update-C")?.state).toBe("observed");

  // when: fresh runtimes restore durable C and the still unanswered generation
  for (const restart of [1, 2]) {
    runtime = openRun(runtime.store, restart);
    expect(runtime.store).not.toBe(checkpoint);
    await runtime.resume();
    expect(runtime.preview(), `restart ${restart}`).toEqual({
      kind: "waiting",
    });
    for (const cardId of ["A", "B", "C"])
      expect(["rejected", "paused"]).toContain(
        (await runtime.reserve(cardId, `restart-${restart}-${cardId}`)).outcome
          .kind,
      );
    expect(runtime.store).toEqual(checkpoint);
  }

  // then: only the current answer releases A, and only its ordinary receipt releases B
  await runtime.clarify();
  expect(runtime.preview()).toEqual({ kind: "claim", cardId: "A" });
  expect((await runtime.reserve("B", "early-B")).outcome.kind).toBe("rejected");
  await runtime.completeCard("A", "impl-A2", "d");
  expect(runtime.preview()).toEqual({ kind: "claim", cardId: "B" });
  await runtime.completeCard("B", "impl-B", "e");
  expect(
    runtime.store.links.map(({ cardId, parent, commit, checkReceipts }) => [
      cardId,
      parent,
      commit,
      checkReceipts.map(({ attemptId }) => attemptId),
    ]),
  ).toEqual([
    ["C", h0, "c".repeat(40), ["checker-C"]],
    ["A", "c".repeat(40), "d".repeat(40), ["checker-A"]],
    ["B", "d".repeat(40), "e".repeat(40), ["checker-B"]],
  ]);
  expect(runtime.store.starts).toEqual([
    "impl-A1",
    "impl-C",
    "reviewer-C",
    "impl-A2",
    "reviewer-A",
    "impl-B",
    "reviewer-B",
  ]);
  await runtime.handoff();
  expect(runtime.store.starts.at(-1)).toBe("reviewer-stage");
  expect(runtime.store.starts).toHaveLength(8);
  expect(runtime.store.verification).toMatchObject({
    verification: { head: "e".repeat(40), candidate: "e".repeat(40) },
    proof: { records: [{ attempt: { id: "checker-stage" } }] },
    review: { review: { attemptId: "reviewer-stage" } },
  });
  const transitions = runtime.store.events;
  for (const [earlier, later] of [
    ["question-open", "commit-C"],
    ["commit-C", "clarification"],
    ["clarification", "commit-A"],
    ["commit-A", "reserve-impl-B"],
    ["commit-B", "reserve-review-stage"],
    ["review-result-stage", "verify"],
    ["verify", "handoff"],
  ] as const) {
    expect(transitions).toContain(earlier);
    expect(transitions).toContain(later);
    expect(transitions.indexOf(earlier)).toBeLessThan(
      transitions.indexOf(later),
    );
  }
  expect(runtime.store.position).toEqual({
    currentId: "final-verification",
    readyId: "final-verification",
  });
  expect(runtime.preview()).toEqual({
    kind: "wait",
    reason: "human-acceptance",
  });
});
