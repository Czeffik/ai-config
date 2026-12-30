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

it("preserves a legacy check result without inventing evidence from its log", () => {
  expect(
    checkSummary({
      argv: ["test"],
      passed: true,
      durationMs: 3,
      output: "regression ran with status 0 on candidate",
    }),
  ).toEqual({
    argv: ["test"],
    passed: true,
    durationMs: 3,
    tree: null,
    exitCode: null,
    verifiedSuites: [],
    logStatus: "available",
    output: "regression ran with status 0 on candidate",
    attempt: null,
  });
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

it.each(["", "  \n  ", "Project check exited with status 7."])(
  "marks absent legacy output as unavailable (%j)",
  (output) => {
    const check = { argv: ["test"], passed: false, durationMs: 3, output };
    expect(checkSummary(check)).toMatchObject({
      logStatus: "unavailable",
      output: "",
    });
  },
);

it("keeps explicit truncation and caps legacy output in UTF-8 bytes", () => {
  const clipped = observeGate(request, {
    ...observation,
    logStatus: "truncated",
  });
  expect(checkSummary(clipped).logStatus).toBe("truncated");
  const legacy = {
    argv: ["test"],
    passed: true,
    durationMs: 3,
    output: "語".repeat(23_000),
  };
  const summary = checkSummary(legacy);
  expect(summary.logStatus).toBe("truncated");
  expect(new TextEncoder().encode(summary.output).length).toBeLessThanOrEqual(
    64 * 1024,
  );
  expect(legacy.output).toHaveLength(23_000);
});

it("preserves an earlier gate log excerpt without certifying completeness", () => {
  const { logStatus: _logStatus, ...legacy } = observation;
  const check = observeGate(request, legacy);
  expect(checkSummary(check)).toMatchObject({
    logStatus: "unavailable",
    output: "regression ran",
    verifiedSuites: ["regression"],
  });
});

it("screens URL credentials even beyond the retained check excerpts", () => {
  const prefix = "x".repeat(90_000);
  const check = { argv: ["verify"], durationMs: 1, passed: true };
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
