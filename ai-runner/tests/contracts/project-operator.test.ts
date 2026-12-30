import { expect, it } from "vitest";
import {
  decodeOperatorRequest,
  operatorContract,
  operatorExamples,
  validateOperatorResponse,
} from "../../src/interfaces/cli/task-operator-contract.js";

it("publishes a strict request and example for each noninteractive operation", () => {
  // given: the contract returned by the inspection helper
  const contract = operatorContract();
  // when: callers use its examples or add untrusted authorization flags
  // then: every documented request decodes without granting any owner privilege
  expect(Object.keys(contract.operations).sort()).toEqual(
    [...new Set(operatorExamples.map((row) => row.operation))].sort(),
  );
  for (const example of operatorExamples) {
    expect(contract.operations[example.operation]!.examples).toContainEqual(
      example,
    );
    expect(decodeOperatorRequest(example)).toEqual(example);
    expect(() => decodeOperatorRequest({ ...example, owner: true })).toThrow();
  }
  expect(() =>
    decodeOperatorRequest({ version: 1, operation: "run" }),
  ).toThrow();
});

it("rejects a changed decision action, missing checkpoint or executable next action", () => {
  // given: a proposed execution bound to one checkpoint
  const target = operatorExamples.find((row) => row.operation === "execute")!;
  const decision = {
    version: 1,
    kind: "decision-required",
    operation: "execute",
    launch: {
      launcher: "/trusted/bin/ai-runner",
      node: "/trusted/bin/node",
      nodeVersion: "26.15.1",
      build: "a".repeat(64),
      entry: "/trusted/dist/entry.js",
      argv: ["--task-helper-v1", "inspect"],
    },
    target,
    next: ["status"],
  };
  // when: the operation, state binding or suggested action is substituted
  // then: the response cannot be interpreted as a valid owner decision request
  expect(validateOperatorResponse(decision)).toEqual(decision);
  for (const change of [
    { operation: "resume" },
    { target: { ...target, expect: undefined } },
    { next: ["execute"] },
    { next: ["run this command"] },
  ]) {
    expect(() =>
      validateOperatorResponse({ ...decision, ...change }),
    ).toThrow();
  }
});

it("selects a pinned task for recipe preview without authorizing effects", () => {
  const preview = operatorExamples.find(
    (row) => row.operation === "preview" && !("task" in row),
  )!;
  const task = "0123456789ab";
  const pinned = { ...preview, task };
  expect(decodeOperatorRequest(pinned)).toEqual(pinned);
  expect(operatorContract().operations.preview).toMatchObject({
    ownerDecision: false,
    examples: [preview, pinned],
  });
  expect(() => decodeOperatorRequest({ ...pinned, task: "latest" })).toThrow();
  expect(() => decodeOperatorRequest({ ...pinned, live: true })).toThrow();
  expect(() =>
    decodeOperatorRequest({ ...pinned, operation: "doctor" }),
  ).toThrow();
});
