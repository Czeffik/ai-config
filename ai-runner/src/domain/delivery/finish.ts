import { z } from "zod";
import { freeze, type DeepReadonly } from "../contracts.js";
import { humanAttestation } from "../evidence.js";
import { evaluatePlanAuthorization } from "../plans/lifecycle.js";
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
type State = Extract<
  ReturnType<typeof import("../plans/lifecycle.js").askQuestion>,
  { kind: "asked" }
>["state"];
type Input = z.infer<typeof command>;
export type FinishIntent = DeepReadonly<
  Omit<Input, "state" | "digest"> & {
    state: State;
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
  const parsed = command.safeParse(raw);
  if (!parsed.success)
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-command" as const,
    });
  const c = parsed.data;
  const state = c.state as State;
  if (!state || typeof state !== "object" || !Array.isArray(state.history))
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
  const active = state.history.at(-1);
  const stored = command.shape.verification.safeParse(
    port.verification?.(c.verification.id),
  );
  if (
    !active ||
    evaluatePlanAuthorization({
      state,
      digest: c.digest,
      planRef: c.planRef,
      operator: c.operator,
      repository: state.repository,
      head: active.head,
    }).kind !== "eligible" ||
    !active.review ||
    !active.approval ||
    c.authority.actor !== c.operator ||
    !stored.success ||
    JSON.stringify(stored.data) !== JSON.stringify(c.verification) ||
    c.verification.runId !== state.runId ||
    c.verification.planRef !== c.planRef ||
    c.verification.head !== c.observedHead ||
    c.verification.candidate !== c.observedTree ||
    c.observedRef !== active.profile.target.branch ||
    !c.clean ||
    (c.action === "ready" ? c.phase !== "verified" : c.phase !== "ready")
  )
    return freeze({
      kind: "rejected" as const,
      reason: "invalid-state" as const,
    });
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
