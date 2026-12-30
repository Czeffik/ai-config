import { expect, it } from "vitest";
import { checkSummary } from "../../src/domain/project-evidence.js";
import { gateRequest, observeGate } from "../../src/domain/project-gates.js";
import { plannedTask } from "../fixtures/project-task.js";

const digest = "sha256:" + "a".repeat(64);
const commandDigest = "sha256:" + "b".repeat(64);
const suite = {
  id: "regression",
  probe: ["/usr/local/bin/node", "-e", "console.log('observed')"],
  input: "",
  expectedDigest: digest,
  commandDigest,
};
const task = plannedTask({ tree: "candidate", phase: "checking" });
const request = gateRequest(task, { image: digest, suites: [suite] }, 3);
const observation = {
  exit: 0,
  durationMs: 8,
  output: "regression ran",
  observation: { exit: 0, digest, commandDigest },
  logStatus: "available" as const,
};

it("summarizes the exact gate and its trusted suite observation", () => {
  const check = observeGate(request, observation);
  expect(checkSummary(check)).toEqual({
    argv: request.argv,
    passed: true,
    durationMs: 8,
    tree: "candidate",
    exitCode: 0,
    verifiedSuites: ["regression"],
    logStatus: "available",
    output: "regression ran",
    attempt: 3,
  });
});

it.each([
  { exit: 3 },
  { observation: null },
  { observation: { ...observation.observation, exit: 2 } },
  { observation: { ...observation.observation, digest: commandDigest } },
  { observation: { ...observation.observation, commandDigest: digest } },
])("does not derive a verified suite from a failed gate (%j)", (change) => {
  const check = observeGate(request, { ...observation, ...change });
  expect(checkSummary({ ...check, passed: true }).verifiedSuites).toEqual([]);
});

it("requires the observed argv to agree with the approved request", () => {
  const check = observeGate(request, observation);
  expect(
    checkSummary({ ...check, argv: ["another-command"] }).verifiedSuites,
  ).toEqual([]);
});

it("withholds credentials assembled by removing control characters without mutating the receipt", () => {
  const output = "check failed\npas\u200bsword=example-value";
  const check = observeGate(request, { ...observation, output });
  expect(checkSummary(check)).toMatchObject({
    logStatus: "withheld",
    output: "",
  });
  expect(check.output).toBe(output);
});

it.each(["", "  \n  "])("marks blank output as unavailable (%j)", (output) => {
  const check = observeGate(request, { ...observation, output });
  expect(checkSummary(check)).toMatchObject({
    logStatus: "unavailable",
    output: "",
  });
});

it.each([
  "Project check exited with status 7.",
  "[project check output truncated]",
])("does not infer missing log metadata from output text (%j)", (output) => {
  const { logStatus: _logStatus, ...uncertain } = observation;
  const check = observeGate(request, { ...uncertain, output });
  expect(checkSummary(check)).toMatchObject({
    logStatus: "unavailable",
    output,
  });
});

it("preserves explicit truncation and caps output in UTF-8 bytes", () => {
  const clipped = observeGate(request, {
    ...observation,
    logStatus: "truncated",
  });
  expect(checkSummary(clipped).logStatus).toBe("truncated");
  const check = observeGate(request, {
    ...observation,
    output: "語".repeat(23_000),
  });
  const summary = checkSummary(check);
  expect(summary.logStatus).toBe("truncated");
  expect(new TextEncoder().encode(summary.output).length).toBeLessThanOrEqual(
    64 * 1024,
  );
  expect(check.output).toHaveLength(23_000);
});

it("screens URL credentials even beyond the retained check excerpts", () => {
  const prefix = "x".repeat(90_000);
  const check = observeGate(request, observation);
  expect(checkSummary({ ...check, output: prefix }).logStatus).toBe(
    "truncated",
  );
  expect(
    checkSummary({
      ...check,
      output: prefix + " 123+ssh://user:private@example.test",
    }),
  ).toMatchObject({
    logStatus: "withheld",
    output: "",
  });
});
