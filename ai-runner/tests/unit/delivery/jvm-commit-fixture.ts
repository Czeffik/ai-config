import { vi } from "vitest";
import type { CardCommitPort } from "../../../src/domain/delivery/evidence.js";
import type { RecoveryPort } from "../../../src/domain/delivery/recovery.js";
import { jvmChainFixture } from "./jvm-links-fixture.js";

export function jvmCommitFixture() {
  const chain = jvmChainFixture();
  const { proof, pending, recovered, pendingFacts, recoveredFacts } = chain;
  const { digest, operator, state, planRef } = chain.command;
  const { intent, link, contributors, codeReview } = proof;
  const base = {
    state,
    digest,
    planRef,
    operator,
    authority: chain.authority,
    expectedVersion: chain.context.expectedStateVersion,
    links: [],
    intent,
  };
  return {
    ...chain,
    prepare: {
      ...base,
      phase: "reviewed",
      observedHead: intent.parent,
      workerEffects: [],
      integrationId: link.id,
      checkReceipts: link.checkReceipts,
      attempts: link.attempts,
      review: link.review,
      correction: proof.correction,
      eventId: "prepared-event",
    },
    recover: {
      ...base,
      observed: recoveredFacts.git.observed,
      eventId: "recovered-event",
    },
    preparePort: {
      readCurrentApproval: vi.fn(chain.context.readCurrentApproval),
      jvmCardProof: vi.fn(pending.jvmCardProof!),
      currentSubject: vi.fn(() => pendingFacts.reviewedSubject),
      activeEffects: () => [],
      schedule: () => ({
        phase: "reviewed",
        corrections: [],
        blockedCards: [],
        workerEffects: [],
        checkedCardId: intent.cardId,
      }),
      codeReview: () => codeReview,
      contributors: () => contributors,
      apply: vi.fn<CardCommitPort["apply"]>(async () => ({ kind: "recorded" })),
    } satisfies CardCommitPort,
    recoverPort: {
      readCurrentApproval: vi.fn(chain.context.readCurrentApproval),
      jvmCardProof: vi.fn(recovered.jvmCardProof!),
      pendingCommit: vi.fn<NonNullable<RecoveryPort["pendingCommit"]>>(
        (runId, planRef, cardId) =>
          runId === intent.runId &&
          planRef === intent.planRef &&
          cardId === intent.cardId
            ? { proof, jvmBuild: pendingFacts.git.build }
            : null,
      ),
      apply: vi.fn<RecoveryPort["apply"]>(async () => ({ kind: "recorded" })),
    } satisfies RecoveryPort,
  };
}
