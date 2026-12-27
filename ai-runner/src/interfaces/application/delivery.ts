import { CliError } from "../cli/cli.js";

export type DeliveryStep =
  | { kind: "assign"; cardId: string }
  | { kind: "fix"; cardId: string }
  | { kind: "check" | "review" | "record" | "verify" | "ready" | "accept" }
  | { kind: "wait"; reason: string };

export type ManualStep = Exclude<DeliveryStep["kind"], "wait">;
type ClaimableStep = Extract<DeliveryStep, { cardId: string }>;

export interface DeliveryApplication {
  next(): DeliveryStep | Promise<DeliveryStep>;
  apply(
    step: Exclude<DeliveryStep, { kind: "wait" }>,
    signal: AbortSignal,
  ): Promise<{ readonly kind: string; readonly reason?: string }>;
}

/** Both entry points take their next operation from the same current checkpoint. */
export async function deliver(
  application: DeliveryApplication,
  signal: AbortSignal,
  manual?: { operation: ManualStep; cardId?: string },
) {
  if (manual?.operation === "accept") {
    const next = await application.next();
    if (next.kind !== "wait" || next.reason !== "human-acceptance")
      throw new CliError(
        "conflict",
        "This run is not awaiting human acceptance.",
      );
    return application.apply({ kind: "accept" }, signal);
  }
  while (!signal.aborted) {
    const step = await application.next();
    if (
      manual &&
      (step.kind !== manual.operation ||
        (manual.cardId !== undefined &&
          (step as Partial<ClaimableStep>).cardId !== manual.cardId))
    )
      throw new CliError(
        "conflict",
        "The current checkpoint does not admit that operation.",
      );
    if (step.kind === "wait") return step;
    const outcome = await application.apply(step, signal);
    if (manual || outcome.kind !== "advanced") return outcome;
  }
  return { kind: "wait", reason: "interrupted" } as const;
}
