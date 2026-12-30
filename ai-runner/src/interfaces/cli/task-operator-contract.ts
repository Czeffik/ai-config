import { z } from "zod";
import { projectTaskVersion } from "../../domain/project-task.js";
import { CliError } from "./cli.js";

const version = 1;
const normalized = z
  .string()
  .min(2)
  .max(4096)
  .startsWith("/")
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const task = z.string().regex(/^[a-f0-9]{12}$/u);
const objectId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u);
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const text = z.string().min(1).max(16_000);
const selection = {
  version: z.literal(version),
  project: normalized,
  home: normalized.optional(),
};
const config = { config: normalized.optional() };
const checkpoint = z.strictObject({
  version: z.literal(projectTaskVersion),
  generation: z.number().int().safe().nonnegative(),
  ref: digest,
  head: objectId,
});
const inputs = { base: objectId, settings: digest };
const inspection = [
  "help",
  "doctor",
  "preview",
  "list",
  "status",
  "report",
] as const;
const effects = [
  "plan",
  "revise",
  "approve",
  "execute",
  "resume",
  "accept",
] as const;
const usages = {
  help: z.strictObject({
    version: selection.version,
    operation: z.literal("help"),
  }),
  doctor: z.strictObject({
    ...selection,
    ...config,
    operation: z.literal("doctor"),
  }),
  preview: z.strictObject({
    ...selection,
    ...config,
    task: task.optional(),
    operation: z.literal("preview"),
  }),
  list: z.strictObject({ ...selection, operation: z.literal("list") }),
  status: z.strictObject({
    ...selection,
    task,
    operation: z.literal("status"),
  }),
  report: z.strictObject({
    ...selection,
    task,
    operation: z.literal("report"),
  }),
  plan: z.strictObject({
    ...selection,
    ...config,
    text,
    expect: z.strictObject(inputs),
    operation: z.literal("plan"),
  }),
  revise: z.strictObject({
    ...selection,
    ...config,
    task,
    text,
    expect: checkpoint.extend(inputs),
    operation: z.literal("revise"),
  }),
  approve: z.strictObject({
    ...selection,
    task,
    expect: checkpoint,
    operation: z.literal("approve"),
  }),
  execute: z.strictObject({
    ...selection,
    task,
    expect: checkpoint,
    operation: z.literal("execute"),
  }),
  resume: z.strictObject({
    ...selection,
    task,
    expect: checkpoint,
    operation: z.literal("resume"),
  }),
  accept: z.strictObject({
    ...selection,
    task,
    expect: checkpoint,
    operation: z.literal("accept"),
  }),
};
const request = z.discriminatedUnion("operation", [
  usages.help,
  usages.doctor,
  usages.preview,
  usages.list,
  usages.status,
  usages.report,
  usages.plan,
  usages.revise,
  usages.approve,
  usages.execute,
  usages.resume,
  usages.accept,
]);
export type OperatorRequest = z.infer<typeof request>;
export type OperatorEffect = Extract<OperatorRequest, { expect: unknown }>;
export type OperatorInspection = (typeof inspection)[number];

// A single request has no raw argv, authorization fields, or executable continuations.
export function decodeOperatorRequest(value: unknown): OperatorRequest {
  const parsed = request.safeParse(value);
  if (!parsed.success)
    throw new CliError(
      "usage",
      "Use one typed request with exact fields from the helper contract. Check the version and operation.",
      2,
    );
  return parsed.data;
}

const sample = {
  version,
  project: "/workspace/project",
  home: "/private/task-store",
} as const;
const sampleConfig = "/private/project-recipe.json";
const sampleTask = "0123456789ab";
const sampleBase = "0123456789abcdef0123456789abcdef01234567";
const sampleRef =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const sampleCheckpoint = {
  version: projectTaskVersion,
  generation: 7,
  ref: sampleRef,
  head: sampleBase,
} as const;
const sampleInputs = { base: sampleBase, settings: sampleRef };
export const operatorExamples = [
  { version, operation: "help" },
  { ...sample, operation: "doctor", config: sampleConfig },
  { ...sample, operation: "preview", config: sampleConfig },
  { ...sample, operation: "preview", config: sampleConfig, task: sampleTask },
  { ...sample, operation: "list" },
  { ...sample, operation: "status", task: sampleTask },
  { ...sample, operation: "report", task: sampleTask },
  {
    ...sample,
    operation: "plan",
    config: sampleConfig,
    text: "Update the reader.",
    expect: sampleInputs,
  },
  {
    ...sample,
    operation: "revise",
    config: sampleConfig,
    task: sampleTask,
    text: "Include the empty case.",
    expect: { ...sampleCheckpoint, ...sampleInputs },
  },
  {
    ...sample,
    operation: "approve",
    task: sampleTask,
    expect: sampleCheckpoint,
  },
  {
    ...sample,
    operation: "execute",
    task: sampleTask,
    expect: sampleCheckpoint,
  },
  {
    ...sample,
    operation: "resume",
    task: sampleTask,
    expect: sampleCheckpoint,
  },
  {
    ...sample,
    operation: "accept",
    task: sampleTask,
    expect: sampleCheckpoint,
  },
] as const satisfies readonly OperatorRequest[];

const inspectionActions = z.enum(inspection);
const action = z.enum([...inspection, ...effects]);
const errorCodes = z.enum([
  "usage",
  "unsupported",
  "build-unavailable",
  "preflight",
  "store",
  "not-found",
  "wrong-project",
  "stale-state",
  "conflict",
  "git-state",
  "unauthorized",
  "recovery-required",
]);
const launch = z.strictObject({
  launcher: z.string(),
  node: z.string(),
  nodeVersion: z.string(),
  build: digest,
  entry: z.string(),
  argv: z.array(z.string()),
});
const checkpointResult = z.looseObject({
  id: task,
  version: z.literal(projectTaskVersion),
  generation: z.number().safe().nonnegative(),
  repo: normalized,
  base: objectId,
  ref: digest,
  head: objectId,
  phase: z.string(),
  pending: z.string().nullable(),
});
const resolution = z.looseObject({
  repo: normalized,
  base: objectId,
  project: z.record(z.string(), z.unknown()),
  team: z.record(z.string(), z.unknown()),
  launcher: z.strictObject({
    revision: objectId,
    path: z.literal("config/models.json"),
    digest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  }),
});
const resultData = {
  help: z.looseObject({
    version: selection.version,
    operations: z.record(z.string(), z.unknown()),
  }),
  preview: resolution.extend({ settings: digest, task: task.optional() }),
  doctor: resolution.extend({
    login: z.boolean().nullable(),
    checksConfigured: z.boolean(),
  }),
  list: z.array(
    z.looseObject({ id: task, repo: normalized, phase: z.string() }),
  ),
  status: checkpointResult,
  report: checkpointResult,
  plan: checkpointResult,
  revise: checkpointResult,
  approve: checkpointResult,
  execute: checkpointResult,
  resume: checkpointResult,
  accept: checkpointResult,
};
const response = z.discriminatedUnion("kind", [
  z.strictObject({
    version: selection.version,
    kind: z.literal("result"),
    operation: action,
    launch,
    data: z.unknown(),
    taskArgv: z.array(z.string()).optional(),
    next: z.array(inspectionActions),
    exit: z.number().int(),
  }),
  z.strictObject({
    version: selection.version,
    kind: z.literal("decision-required"),
    operation: z.enum(effects),
    launch,
    target: request,
    next: z.array(inspectionActions),
  }),
  z.strictObject({
    version: selection.version,
    kind: z.literal("error"),
    code: errorCodes,
    message: z.string(),
    next: z.array(inspectionActions),
  }),
]);
export type OperatorResponse = z.infer<typeof response>;
export type OperatorLaunch = z.infer<typeof launch>;

export function validateOperatorResponse(value: unknown): OperatorResponse {
  const output = response.parse(value);
  if (output.kind === "result")
    return { ...output, data: resultData[output.operation].parse(output.data) };
  if (
    output.kind === "decision-required" &&
    output.target.operation !== output.operation
  )
    throw Error("A decision requires its exact matching request.");
  return output;
}

export function operatorContract() {
  return {
    version,
    operations: Object.fromEntries(
      [...inspection, ...effects].map((operation) => [
        operation,
        {
          ownerDecision: (effects as readonly string[]).includes(operation),
          request: z.toJSONSchema(usages[operation]),
          result: z.toJSONSchema(resultData[operation]),
          example: operatorExamples.find((row) => row.operation === operation),
          examples: operatorExamples.filter(
            (row) => row.operation === operation,
          ),
        },
      ]),
    ),
    response: z.toJSONSchema(response),
    errorCodes: errorCodes.options,
    nextIs:
      "Read-only operation names. Supply a typed request for the same target.",
  };
}
