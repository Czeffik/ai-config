import { z } from "zod";
import {
  freeze,
  containsCredential,
  type DeepReadonly,
} from "./contract-values.js";
import type { ProjectTask, TaskCheck } from "./project-task.js";

const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,48}$/);
const argument = z
  .string()
  .max(4096)
  .refine((a) => !a.includes("\0"));
export const commandSchema = z
  .array(argument)
  .min(1)
  .max(64)
  .refine((args) => !!args[0]?.trim());
const suite = z.strictObject({
  id,
  probe: commandSchema.refine((args) =>
    /^\/(usr\/(local\/)?)?bin\/[A-Za-z0-9._+-]+$/.test(args[0]!),
  ),
  input: z.string().max(8192),
  expectedDigest: digest,
});
export const environmentSchema = z.strictObject({
  image: digest,
  suites: z
    .array(suite)
    .min(1)
    .max(16)
    .refine((rows) => new Set(rows.map((s) => s.id)).size === rows.length),
});
export type Environment = DeepReadonly<z.infer<typeof environmentSchema>>;
export const writerSchema = z.strictObject({
  summary: z.string().trim().min(1).max(4000),
  checks: z.array(id).max(16),
});
export function validateWriter(
  raw: unknown,
  environment: Environment,
  initiation: "writer" | "runner",
) {
  const parsed = writerSchema.safeParse(raw);
  if (!parsed.success || containsCredential(parsed.data)) return null;
  const { checks } = parsed.data;
  // A turn requests an ordered prefix. The runner always finishes the sequence.
  if (
    (initiation === "writer") !== !!checks.length ||
    checks.some((name, i) => name !== environment.suites[i]?.id)
  )
    return null;
  return freeze(parsed.data);
}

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
export type GateObservation = Readonly<{
  exit: number;
  durationMs: number;
  output: string;
  observation: Readonly<{ exit: number; digest: string }> | null;
}>;
export function observeGate(request: GateRequest, result: GateObservation) {
  const { suite } = request;
  const passed =
    result.exit === 0 &&
    (suite === null
      ? result.observation === null
      : result.observation?.exit === 0 &&
        result.observation.digest === suite.expectedDigest);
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
        result.observation?.exit === 0 &&
        result.observation.digest === request.suite?.expectedDigest
      );
    })
  );
}
