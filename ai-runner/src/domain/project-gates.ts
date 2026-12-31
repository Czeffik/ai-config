import { freeze } from "./contract-values.js";
import type { Environment } from "./project-policy.js";

type GateContext = Readonly<{
  id: string;
  ref: string;
  head: string;
  cursor: number;
  tree: string | null;
  phase: string;
  setupDone: number;
  project: {
    timeoutSeconds: number;
    setup: readonly (readonly string[])[];
    checks: readonly (readonly string[])[];
  };
  checks: readonly GateResult[];
}>;

export function gateRequest(
  task: GateContext,
  environment: Environment,
  attempt: number,
  index: number = task.checks.length,
) {
  const setup = task.phase === "setup";
  const position = setup ? task.setupDone : index;
  return freeze({
    id: task.id,
    ref: task.ref,
    parent: task.head,
    step: task.cursor,
    tree: task.tree!,
    attempt,
    image: environment.image,
    timeoutSeconds: task.project.timeoutSeconds,
    index: position,
    argv: (setup ? task.project.setup : task.project.checks)[position]!,
    suite: setup ? null : environment.suites[position]!,
  });
}
export type GateRequest = ReturnType<typeof gateRequest>;
export type CheckLogStatus =
  "available" | "unavailable" | "truncated" | "withheld";
export type GateNotStarted = Readonly<{
  kind: "notStarted";
  reason: string;
  exit?: never;
}>;
export type GateObservation = Readonly<{
  kind?: never;
  exit: number;
  durationMs: number;
  output: string;
  logStatus?: CheckLogStatus;
  observation: Readonly<{
    exit: number;
    digest: string;
    commandDigest: string;
  }> | null;
}>;

export function validGateRefusal(
  value: GateObservation | GateNotStarted,
): value is GateNotStarted {
  return (
    value.kind === "notStarted" &&
    typeof value.reason === "string" &&
    !!value.reason.trim() &&
    Object.keys(value).every((key) => key === "kind" || key === "reason")
  );
}

export function observedSuite(
  suite: GateRequest["suite"],
  observation: GateObservation["observation"] | undefined,
) {
  return (
    !!suite &&
    observation?.exit === 0 &&
    observation.commandDigest === suite.commandDigest &&
    observation.digest === suite.expectedDigest
  );
}

export function observeGate(request: GateRequest, result: GateObservation) {
  const { suite } = request;
  const passed =
    result.exit === 0 &&
    (suite === null
      ? result.observation === null
      : observedSuite(suite, result.observation));
  return freeze({ ...result, request, argv: request.argv, passed });
}
export type GateResult = ReturnType<typeof observeGate>;
export function passedGates(
  task: GateContext,
  environment: Environment,
  attempt: number,
) {
  return (
    task.checks.length === task.project.checks.length &&
    task.checks.length === environment.suites.length &&
    task.checks.every((check, index) => {
      const request = gateRequest(task, environment, attempt, index);
      return (
        check.passed &&
        check.exit === 0 &&
        JSON.stringify(request) === JSON.stringify(check.request) &&
        JSON.stringify(request.argv) === JSON.stringify(check.argv) &&
        observedSuite(request.suite, check.observation)
      );
    })
  );
}
