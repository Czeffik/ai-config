import { z } from "zod";
import { freeze, type DeepReadonly } from "../contracts.js";
import { humanAttestation } from "../evidence.js";
import type { PlanState } from "../plans/lifecycle.js";
import { isApprovedPlan, planSnapshot } from "./approval.js";
const id = z.string().refine((value) => value.trim().length > 0);
const gitObject = z.string().regex(/^[a-f0-9]{40}$/);
const command = z.strictObject({
  state: z.unknown(),
  digest: z.custom<(value: string) => string>((v) => typeof v === "function"),
  planRef: id,
  operator: id,
  authority: z.strictObject({ actor: id, proofId: id }),
  expectedVersion: z.number().int().nonnegative().safe(),
  phase: z.enum(["verified", "ready"]),
  observedHead: gitObject,
  observedTree: gitObject,
  observedRef: id,
  clean: z.boolean(),
  action: z.enum(["ready", "accept"]),
  verification: z.strictObject({
    id,
    runId: id,
    planRef: id,
    head: gitObject,
    candidate: gitObject,
  }),
  acceptance: humanAttestation.nullable(),
  eventId: id,
});
type Input = z.infer<typeof command>;
export type FinishIntent = DeepReadonly<
  Omit<Input, "state" | "digest"> & {
    state: PlanState;
    planReviewId: string;
    approvalProofId: string;
  }
>;
/** CAS the full plan, exact trusted final verification and current Git tree and phase.
 * Ready requires recorded verification; acceptance requires a separately authenticated
 * human attestation for that verification and HEAD. Persist the outcome and event atomically. */
export interface FinishPort {
  verification?(id: string): unknown;
  apply(
    intent: FinishIntent,
  ): Promise<Readonly<{ kind: "recorded" | "conflict" }>>;
}
export async function finishStage(raw: unknown, port: FinishPort) {
  const input = validateFinishInput(raw);
  if (input.kind === "rejected") return input;
  const { c, plan } = input;
  const verified = validateStageReceipt(
    port.verification?.(c.verification.id),
    c,
    plan,
  );
  if (verified.kind === "rejected") return verified;
  const { state, active } = verified;
  if (
    c.action === "ready"
      ? c.acceptance !== null
      : !c.acceptance ||
        c.acceptance.kind !== "acceptance" ||
        c.acceptance.operator !== c.operator ||
        c.acceptance.planRef !== c.planRef ||
        c.acceptance.head !== c.observedHead ||
        c.acceptance.verificationReceiptId !== c.verification.id
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  const { digest: _digest, ...rest } = c;
  const result = await port.apply(
    freeze({
      ...rest,
      state: structuredClone(state),
      planReviewId: active.review.receiptId,
      approvalProofId: active.approval.proofId,
    }),
  );
  return result.kind === "recorded"
    ? freeze({
        kind: c.action === "ready" ? ("ready" as const) : ("accepted" as const),
        planRef: c.planRef,
        verificationId: c.verification.id,
        eventId: c.eventId,
      })
    : freeze({ kind: "rejected" as const, reason: "state-conflict" as const });
}

function validateFinishInput(raw: unknown) {
  const parsed = command.safeParse(raw);
  if (!parsed.success)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-command" as const,
    });
  const c = parsed.data;
  const plan = planSnapshot(c.state);
  if (!plan)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  return { kind: "valid" as const, c, plan };
}

function validateStageReceipt(
  raw: unknown,
  c: Input,
  plan: NonNullable<ReturnType<typeof planSnapshot>>,
) {
  const stored = command.shape.verification.safeParse(raw);
  if (
    !isApprovedPlan(plan, c) ||
    !stored.success ||
    JSON.stringify(stored.data) !== JSON.stringify(c.verification) ||
    c.verification.runId !== plan.state.runId ||
    c.verification.planRef !== c.planRef ||
    c.verification.head !== c.observedHead ||
    c.verification.candidate !== c.observedTree ||
    c.observedRef !== plan.active.profile.target.branch ||
    !c.clean ||
    (c.action === "ready" ? c.phase !== "verified" : c.phase !== "ready")
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  return { kind: "valid" as const, ...plan };
}
