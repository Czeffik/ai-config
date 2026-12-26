import type { DeliveryJob, LocalWork } from "../workers/protocol.js";

export function handle({ consumer, event }: DeliveryJob) {
  const work: LocalWork = {
    changes: [
      {
        key: event.id,
        previous: null,
        value: {
          attemptId: event.attemptId,
          transitionId: event.transitionId,
          evidenceIds: [...event.evidenceIds],
        },
      },
    ],
    followUps: [
      {
        id: `${consumer}:${event.id}`,
        payload: { attemptId: event.attemptId },
      },
    ],
  };
  return { kind: "complete", work };
}
