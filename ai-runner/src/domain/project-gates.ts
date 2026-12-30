import { freeze } from "./contract-values.js";
import type { ProjectTask, TaskCheck } from "./project-task.js";
import type { Environment } from "./project-policy.js";
export function gateRequest(
  task: ProjectTask,
  environment: Environment,
  attempt: number,
  index = task.checks.length,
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
export type GateObservation = Readonly<{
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
  task: ProjectTask,
  environment: Environment,
  attempt: number,
) {
  return (
    task.checks.length === task.project.checks.length &&
    task.checks.length === environment.suites.length &&
    task.checks.every((check: TaskCheck, index) => {
      const result = check as Partial<GateResult>;
      const request = gateRequest(task, environment, attempt, index);
      return (
        check.passed &&
        result.exit === 0 &&
        JSON.stringify(request) === JSON.stringify(result.request) &&
        JSON.stringify(request.argv) === JSON.stringify(check.argv) &&
        observedSuite(request.suite, result.observation)
      );
    })
  );
}
