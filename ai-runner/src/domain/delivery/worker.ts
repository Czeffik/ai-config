import { z } from "zod";
const id = z.string().refine((value) => value.trim().length > 0);
const generation = z.number().int().positive().safe();
const gitObject = z.string().regex(/^[a-f0-9]{40}$/);
const worker = z.strictObject({
  runId: id,
  planRef: id,
  cardId: id,
  attemptId: id,
  claimId: id,
  generation,
  role: z.literal("implementer"),
  scope: z.literal("card"),
  step: z.enum(["implementer", "correction"]),
  path: z.string().startsWith("/"),
  head: gitObject,
  status: z.enum(["pending", "registered"]),
});
const completion = worker
  .pick({
    runId: true,
    planRef: true,
    cardId: true,
    attemptId: true,
    claimId: true,
    generation: true,
  })
  .extend({
    kind: z.literal("role-completion"),
    outcome: z.literal("completed"),
    candidate: gitObject,
    ref: id,
    worker: id,
  });
export type WorkerReservation = z.infer<typeof worker>;
export interface WorkerLookup {
  workerReservation?(attemptId: string): unknown;
}
export interface CompletionLookup extends WorkerLookup {
  workerCompletion?(attemptId: string): unknown;
}

const parseReservation = worker.safeParse;

const parseCompletion = completion.safeParse;

export function readWorker(
  port: WorkerLookup,
  expected: Pick<
    WorkerReservation,
    "runId" | "planRef" | "cardId" | "attemptId" | "head" | "status"
  >,
) {
  const parsed = parseReservation(port.workerReservation?.(expected.attemptId));
  if (!parsed.success) return null;
  const r = parsed.data;
  return r.runId === expected.runId &&
    r.planRef === expected.planRef &&
    r.cardId === expected.cardId &&
    r.attemptId === expected.attemptId &&
    r.head === expected.head &&
    r.status === expected.status
    ? r
    : null;
}

export function readCompletion(
  port: CompletionLookup,
  reservation: WorkerReservation,
) {
  const parsed = parseCompletion(
    port.workerCompletion?.(reservation.attemptId),
  );
  if (!parsed.success) return null;
  const c = parsed.data;
  return c.runId === reservation.runId &&
    c.planRef === reservation.planRef &&
    c.cardId === reservation.cardId &&
    c.attemptId === reservation.attemptId &&
    c.claimId === reservation.claimId &&
    c.generation === reservation.generation
    ? c
    : null;
}
