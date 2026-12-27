import { z } from "zod";
import { freeze, type DeepReadonly } from "../contracts.js";
import { humanAttestation } from "../evidence.js";
import type { PlanState } from "../plans/lifecycle.js";
import { same } from "../coordination/identity.js";
import {
  approvedPlanSnapshot,
  planSnapshot,
  type PlanApprovalLookup,
} from "./approval.js";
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
    jvm?: {
      observation: JvmFinishObservation;
      acceptance: JvmAcceptanceProof | null;
    };
  }
>;
/** CAS the full plan, exact trusted final verification and current Git tree and phase.
 * Ready requires recorded verification; acceptance requires a separately authenticated
 * human attestation for that verification and HEAD. Persist the outcome and event atomically. */
export interface FinishPort extends PlanApprovalLookup {
  /** Return the projection of the complete current stage verification. */
  verification?(id: string): unknown;
  /** Independently observe the current run, authenticated authority and clean task checkout. */
  observeJvmFinish?(intent: FinishIntent): JvmFinishObservation | null;
  /** Verify that the human made this decision within the current ready version. */
  authenticatedAcceptance?(
    runId: string,
    id: string,
  ): JvmAcceptanceProof | null;
  apply(
    intent: FinishIntent,
  ): Promise<Readonly<{ kind: "recorded" | "conflict" }>>;
}
export type JvmFinishObservation = Readonly<
  Pick<
    FinishIntent,
    | "phase"
    | "observedHead"
    | "observedTree"
    | "observedRef"
    | "clean"
    | "authority"
  > & { runId: string; version: number }
>;

export type JvmAcceptanceProof = Readonly<{
  runId: string;
  version: number;
  authority: FinishIntent["authority"];
  attestation: Extract<
    NonNullable<FinishIntent["acceptance"]>,
    { kind: "acceptance" }
  >;
}>;

type ApprovedPlan = NonNullable<ReturnType<typeof approvedPlanSnapshot>>;

export async function finishStage(raw: unknown, port: FinishPort) {
  const input = validateFinishInput(raw, port);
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
  const intent: FinishIntent = freeze({
    ...rest,
    state: structuredClone(state),
    planReviewId: active.review.receiptId,
    approvalProofId: active.approval.proofId,
  });
  const authorized =
    active.profile.version === 2 ? bindJvmFinish(intent, port) : intent;
  if (!authorized)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  const result = await port.apply(authorized);
  return result.kind === "recorded"
    ? freeze({
        kind: c.action === "ready" ? ("ready" as const) : ("accepted" as const),
        planRef: c.planRef,
        verificationId: c.verification.id,
        eventId: c.eventId,
      })
    : freeze({ kind: "rejected" as const, reason: "state-conflict" as const });
}

function bindJvmFinish(
  intent: FinishIntent,
  port: FinishPort,
): FinishIntent | null {
  const current = port.observeJvmFinish?.(intent);
  if (
    !current ||
    current.version !== intent.expectedVersion ||
    current.runId !== intent.state.runId ||
    current.phase !== intent.phase ||
    current.observedHead !== intent.observedHead ||
    current.observedTree !== intent.observedTree ||
    current.observedRef !== intent.observedRef ||
    current.clean !== true ||
    !same(current.authority, intent.authority)
  )
    return null;
  const proof = intent.acceptance
    ? port.authenticatedAcceptance?.(intent.state.runId, intent.acceptance.id)
    : null;
  if (
    intent.action === "accept" &&
    (!proof ||
      proof.runId !== intent.state.runId ||
      proof.version !== current.version ||
      !same(proof.authority, current.authority) ||
      !same(proof.attestation, intent.acceptance))
  )
    return null;
  return freeze({
    ...intent,
    jvm: structuredClone({ observation: current, acceptance: proof ?? null }),
  });
}

function validateFinishInput(raw: unknown, port: FinishPort) {
  const parsed = command.safeParse(raw);
  if (!parsed.success)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-command" as const,
    });
  const c = parsed.data;
  const plan = approvedPlanSnapshot(planSnapshot(c.state), c, port);
  if (!plan)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  return { kind: "valid" as const, c, plan };
}

function validateStageReceipt(raw: unknown, c: Input, plan: ApprovedPlan) {
  const stored = command.shape.verification.safeParse(raw);
  if (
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
