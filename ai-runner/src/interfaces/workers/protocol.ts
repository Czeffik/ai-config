import { z } from "zod";
import { outboxEvent } from "../../domain/operations.js";

export const consumer = z.enum(["candidate", "review", "usage", "worktree"]);
export type Consumer = z.infer<typeof consumer>;
export const epoch = z.strictObject({
  runId: z.string().min(1),
  token: z.uuid(),
});
export type Epoch = Readonly<z.infer<typeof epoch>>;

const replay = z.enum(["transactional", "inspect"]);
export type Replay = z.infer<typeof replay>;
const implementation = z.string().regex(/^sha256-v1:[0-9a-f]{64}$/);
const handlerBinding = z.strictObject({
  handler: z.string(),
  replay,
  implementation: implementation.nullable(),
});
export type HandlerBinding = Readonly<z.infer<typeof handlerBinding>>;

export function sameTransactionalHandler(
  earlier: HandlerBinding,
  next: HandlerBinding,
) {
  return (
    earlier.replay === "transactional" &&
    next.replay === "transactional" &&
    earlier.handler === next.handler &&
    implementation.safeParse(earlier.implementation).success &&
    earlier.implementation === next.implementation
  );
}

const facts = z.record(z.string(), z.json());
const localWork = z.strictObject({
  changes: z
    .array(
      z.strictObject({
        key: z.string().min(1),
        previous: facts.nullable(),
        value: facts,
      }),
    )
    .optional(),
  followUps: z
    .array(
      z.strictObject({
        id: z.string().min(1),
        payload: facts,
      }),
    )
    .optional(),
});
export const effectResult = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("complete"), work: localWork.optional() }),
  z.strictObject({ kind: z.literal("failed") }),
]);
export type LocalWork = z.infer<typeof localWork>;

export const deliveryJob = z.strictObject({
  consumer,
  event: outboxEvent,
  generation: z.number().int().positive(),
  leaseId: z.uuid(),
});
export type DeliveryJob = Readonly<z.infer<typeof deliveryJob>>;
export const parentMessage = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("admit"),
    epoch,
    home: z.string(),
    binding: handlerBinding,
    environmentKeys: z.array(z.string()),
  }),
  z.strictObject({ kind: z.literal("deliver"), epoch, job: deliveryJob }),
]);
export const workerMessage = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("ready"), epoch }),
  z.strictObject({
    kind: z.literal("result"),
    epoch,
    leaseId: z.uuid(),
    result: z.union([
      effectResult,
      z.strictObject({ kind: z.literal("handler-unavailable") }),
    ]),
  }),
]);
