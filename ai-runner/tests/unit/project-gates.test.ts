import {
  environmentSchema,
  writerSchema,
  validateWriter,
} from "../../src/domain/project-policy.js";
import { it, expect } from "vitest";
import {
  gateRequest,
  observeGate,
  passedGates,
} from "../../src/domain/project-gates.js";
import { plannedTask } from "../fixtures/project-task.js";

const digit = "sha256:" + "a".repeat(64);
const suite = {
  id: "test",
  probe: ["/usr/local/bin/node", "-e", "console.log('ok')"],
  input: "",
  expectedDigest: digit,
};
const environment = { image: digit, suites: [suite] };
const task = plannedTask({ tree: "new", phase: "checking" });
const gate = gateRequest(task, environment, 3);
const evidence = {
  exit: 0,
  durationMs: 5,
  output: "ok",
  observation: { exit: 0, digest: digit },
};

it("accepts only approved check IDs and never accepts a claimed pass or file list", () => {
  // given: an approved test
  const answer = { summary: "Updated", checks: ["test"] };
  // when: a writer asks to run it
  // then: only a structured request is accepted
  expect(validateWriter(answer, environment, "writer")).toEqual(answer);
  expect(validateWriter(answer, environment, "runner")).toBeNull();
  for (const checks of [["unknown"], ["test", "test"], [], ["test", "build"]])
    expect(
      validateWriter({ ...answer, checks }, environment, "writer"),
    ).toBeNull();
  expect(writerSchema.safeParse({ ...answer, passed: true }).success).toBe(
    false,
  );
  expect(writerSchema.safeParse({ ...answer, edits: [] }).success).toBe(false);
  expect(
    environmentSchema.safeParse({ ...environment, suites: [suite, suite] })
      .success,
  ).toBe(false);
});

it("requires the same suite, observed exit, digest, candidate, attempt, approval and environment", () => {
  // given: a runner observation for one candidate
  const pass = observeGate(gate, evidence);
  // when: a verified result is compared to the same frozen inputs
  // then: it covers exactly one required gate
  expect(passedGates({ ...task, checks: [pass] }, environment, 3)).toBe(true);
  for (const observation of [
    null,
    { exit: 1, digest: digit },
    { exit: 0, digest: "fake" },
  ]) {
    expect(observeGate(gate, { ...evidence, observation }).passed).toBe(false);
    expect(
      passedGates(
        { ...task, checks: [Object.assign({}, pass, { observation })] },
        environment,
        3,
      ),
    ).toBe(false);
  }
  for (const patch of [
    { tree: "other" },
    { head: "elsewhere" },
    { ref: "stale" },
    { cursor: 2 },
    { id: "another" },
  ]) {
    expect(
      passedGates({ ...task, checks: [pass], ...patch }, environment, 3),
    ).toBe(false);
  }
  expect(passedGates({ ...task, checks: [pass] }, environment, 4)).toBe(false);
  expect(
    passedGates(
      { ...task, checks: [pass] },
      { ...environment, image: "different" },
      3,
    ),
  ).toBe(false);
  expect(
    passedGates(
      { ...task, checks: [pass] },
      { ...environment, suites: [{ ...suite, input: "different" }] },
      3,
    ),
  ).toBe(false);
});
