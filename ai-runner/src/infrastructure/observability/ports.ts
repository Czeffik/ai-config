import type { DeliveryPort } from "../../domain/coordination/delivery.js";
import type { RoleCompletionPort } from "../../domain/coordination/roles.js";
import type { RoleTransitionPort } from "../../domain/operations.js";
import type { BoundaryTelemetry } from "./local.js";

export function observeDeliveryPort(
  telemetry: BoundaryTelemetry,
  port: DeliveryPort,
): DeliveryPort {
  return {
    apply(intent) {
      const { event, usage } = intent;
      const assignment = usage?.inputs.assignment;
      return telemetry.observe(
        "delivery",
        {
          runId: event.runId,
          eventId: event.id,
          attemptId: event.attemptId,
          category: intent.next.consumer,
          ...(assignment ? { assignmentId: assignment.id } : {}),
          ...(assignment?.scope.kind === "card"
            ? { cardId: assignment.scope.cardId }
            : {}),
        },
        () => port.apply(intent),
      );
    },
  };
}

export function observeRoleCompletionPort(
  telemetry: BoundaryTelemetry,
  port: RoleCompletionPort,
): RoleCompletionPort {
  return {
    apply(intent) {
      const { event, evidence } = intent;
      const assignment = evidence.observation.assignment;
      return telemetry.observe(
        "transition",
        {
          runId: event.runId,
          eventId: event.id,
          attemptId: event.attemptId,
          assignmentId: assignment.id,
          ...(assignment.scope.kind === "card"
            ? { cardId: assignment.scope.cardId }
            : {}),
        },
        () => port.apply(intent),
      );
    },
  };
}

export function observeRoleTransitionPort(
  telemetry: BoundaryTelemetry,
  port: RoleTransitionPort,
): RoleTransitionPort {
  return {
    apply(intent) {
      return telemetry.observe(
        "transition",
        {
          runId: intent.runId,
          eventId: intent.eventId,
          attemptId: intent.attemptId,
        },
        () => port.apply(intent),
      );
    },
  };
}
