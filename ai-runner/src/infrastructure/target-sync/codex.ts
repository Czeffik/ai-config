import type { EffectReservation } from "../../domain/coordination/effects.js";
import type { CodexObservation, CodexRoleRequest } from "../codex/adapter.js";

type ConflictRequest = Readonly<{
  reservation: EffectReservation;
  prompt: string;
  access: "read-only";
  outputBytes: number;
  timeoutSeconds: number;
}>;
type Projection = Readonly<{
  directory: string;
  object: string;
  access: "read";
}>;

export function codexConflictTransport(
  codex: {
    start(
      request: CodexRoleRequest,
      signal?: AbortSignal,
    ): Promise<CodexObservation>;
  },
  runtime: Readonly<{ rules: string; maxPromptBytes: number }>,
) {
  return (
    request: ConflictRequest,
    projection: Projection,
    signal?: AbortSignal,
  ) => {
    const { reservation, access } = request;
    const { target } = reservation;
    if (
      target.kind !== "model" ||
      target.assignment.role !== "conflict-resolution" ||
      !target.sync ||
      access !== "read-only" ||
      projection.access !== "read"
    )
      throw Error("Conflict launch requires the versioned read-only boundary");
    return codex.start(
      {
        reservationId: reservation.id,
        assignment: target.assignment,
        outputMode: {
          kind: "conflict",
          version: 1,
          previewId: target.sync.previewId,
        },
        projection,
        profile: {
          id: target.assignment.profileId,
          timeoutMs: Math.floor(request.timeoutSeconds * 1000),
          maxOutputBytes: request.outputBytes,
          maxPromptBytes: runtime.maxPromptBytes,
        },
        rules: runtime.rules,
        task: request.prompt,
      },
      signal,
    );
  };
}
