import { expect, it, vi } from "vitest";
import {
  finishOrdinaryStage,
  recordOrdinaryReview,
  recordOrdinaryVerification,
  reserveOrdinaryReview,
  type OrdinaryFinishPort,
  type OrdinaryVerificationPosition,
} from "../../../src/domain/coordination/ordinary-delivery.js";
import { same } from "../../../src/domain/coordination/identity.js";
import { finding } from "../review/fixtures.js";
import { jvmOrdinaryReviewFixture } from "./jvm-ordinary-review-fixture.js";

const advisory = finding({
  id: "document-health-endpoint",
  scope: "stage",
  severity: "minor",
  priority: "nice-to-have",
});

async function handoff() {
  const {
    f,
    port: reviewPort,
    facts: build,
    subject,
    contributors,
    reserveRequest,
    resultRequest,
    stageRequest,
    reviewFacts,
    verification,
  } = await jvmOrdinaryReviewFixture("stage");
  expect(
    (await reserveOrdinaryReview(reserveRequest(), f.digest, reviewPort)).kind,
  ).toBe("reserved");
  expect(
    (
      await recordOrdinaryReview(
        resultRequest([advisory]),
        f.digest,
        reviewFacts,
        reviewPort,
      )
    ).kind,
  ).toBe("passed");
  expect(
    (await recordOrdinaryVerification(stageRequest(), f.digest, reviewPort))
      .kind,
  ).toBe("verified");
  const record = verification()!;
  const { head, tree, ref } = subject;
  let position: OrdinaryVerificationPosition =
    reviewPort.verificationPosition();
  const port = {
    ...reviewPort,
    verificationPosition: vi.fn(() => position),
    acceptance: vi.fn(() => null),
    authenticatedAcceptance: vi.fn<
      NonNullable<OrdinaryFinishPort["authenticatedAcceptance"]>
    >(() => null),
    finish: vi.fn<OrdinaryFinishPort["finish"]>(async (intent) => {
      if (
        !same(intent.expected.run, f.run()) ||
        !same(intent.position, position) ||
        !same(
          intent.expected.proof.jvmBuild,
          reviewPort.ordinaryJvmBuildFacts(f.run().subject),
        )
      )
        return { kind: "conflict" };
      position = intent.nextPosition;
      f.updateRun({
        version: f.run().version + 1,
        phase: intent.intent.action === "ready" ? "ready" : "accepted",
      });
      return { kind: "recorded" };
    }),
  } satisfies OrdinaryFinishPort;
  const command = () => ({
    state: f.run().state,
    digest: f.digest,
    planRef: f.owner.planRef,
    operator: f.run().state.owner,
    authority: f.request().authority,
    expectedVersion: f.run().version,
    phase: "verified" as const,
    observedHead: head,
    observedTree: tree,
    observedRef: ref,
    clean: true,
    action: "ready" as const,
    verification: record.verification,
    acceptance: null,
    eventId: "handoff-event",
  });
  const acceptCommand = () => {
    const ready = command();
    return {
      ...ready,
      phase: "ready" as const,
      action: "accept" as const,
      acceptance: {
        version: 1 as const,
        kind: "acceptance" as const,
        id: "human-acceptance",
        planRef: ready.planRef,
        operator: ready.operator,
        head: ready.observedHead,
        verificationReceiptId: ready.verification.id,
      },
      eventId: "acceptance-event",
    };
  };
  return {
    f,
    port,
    record,
    command,
    acceptCommand,
    subject,
    build,
    contributors,
  };
}

it("ordinarily hands off only the complete current stage and exact authenticated owner decision", async () => {
  // given a complete checked and independently reviewed ordinary JVM stage
  const {
    f,
    port,
    record,
    command,
    acceptCommand,
    subject,
    build,
    contributors,
  } = await handoff();
  const ready = command();
  const { attemptId, findings } = record.review.review;
  expect(findings).toMatchObject([
    { id: advisory.id, severity: "nice-to-have" },
  ]);
  expect(record.jvmReview).toEqual({
    reservation: port.ordinaryReview(attemptId),
    settlement: port.ordinaryReviewSettlement(attemptId),
  });
  // when the live checkout, chain, review or current verification pointer disagrees
  f.updateRun({ subject: { ...subject, clean: false } });
  expect((await finishOrdinaryStage(ready, f.digest, port)).kind).toBe(
    "rejected",
  );
  f.updateRun({ subject });
  port.ordinaryJvmBuildFacts.mockReturnValue({
    ...build,
    source: { ...build.source, revisionCount: 22 },
  });
  expect((await finishOrdinaryStage(ready, f.digest, port)).kind).toBe(
    "rejected",
  );
  port.ordinaryJvmBuildFacts.mockReturnValue(build);
  expect(
    (
      await finishOrdinaryStage(ready, f.digest, {
        ...port,
        jvmCardProof: () => null,
      })
    ).kind,
  ).toBe("rejected");
  port.currentSubject.mockReturnValueOnce({
    ...port.currentSubject(),
    reviewId: "stale-review",
  });
  expect((await finishOrdinaryStage(ready, f.digest, port)).kind).toBe(
    "rejected",
  );
  port.verificationPosition.mockReturnValueOnce({
    currentId: "superseded",
    readyId: null,
  });
  expect((await finishOrdinaryStage(ready, f.digest, port)).kind).toBe(
    "rejected",
  );
  expect(port.finish).not.toHaveBeenCalled();
  // then only the current checked commit can become ready
  expect((await finishOrdinaryStage(ready, f.digest, port)).kind).toBe("ready");
  const accept = acceptCommand();
  // when a caller fabricates a decision from the ready receipt or repeats the old version
  expect((await finishOrdinaryStage(accept, f.digest, port)).kind).toBe(
    "rejected",
  );
  port.authenticatedAcceptance.mockReturnValue({
    runId: f.owner.runId,
    version: accept.expectedVersion,
    authority: accept.authority,
    attestation: accept.acceptance,
  });
  expect(
    (
      await finishOrdinaryStage(
        { ...accept, expectedVersion: ready.expectedVersion },
        f.digest,
        port,
      )
    ).kind,
  ).toBe("rejected");
  const blockedReview = {
    ...record.review,
    review: { ...record.review.review, findings: [blockingFinding] },
  };
  port.ordinaryVerification.mockReturnValue({
    ...record,
    review: blockedReview,
  });
  port.codeReview.mockReturnValueOnce(blockedReview);
  expect((await finishOrdinaryStage(accept, f.digest, port)).kind).toBe(
    "rejected",
  );
  expect(port.finish).toHaveBeenCalledTimes(1);
  port.ordinaryVerification.mockReturnValue(record);
  // then the current authenticated decision is accepted once
  expect((await finishOrdinaryStage(accept, f.digest, port)).kind).toBe(
    "accepted",
  );
  expect(f.run().phase).toBe("accepted");
  expect(port.finish).toHaveBeenCalledTimes(2);
  expect(port.finish).toHaveBeenLastCalledWith(
    expect.objectContaining({ contributors }),
  );
});

const blockingFinding = {
  id: "open-regression",
  location: "src/Application.java",
  severity: "must-fix" as const,
  priority: "P1",
  rule: "Keep the tested endpoint available",
  trigger: "Request the health endpoint",
  impact: "The health endpoint is unavailable",
  evidence: ["Failing request"],
  reproduction: "Request the health endpoint after startup",
  expectedResolution: "Restore the endpoint",
};

it.each([
  "blocking finding",
  "foreign run and plan",
  "card review",
  "historical author",
  "missing advisory finding",
] as const)(
  "rejects a matching stored verification and current review with a %s",
  async (change) => {
    // given the stage verification and the live code review use the same receipt ID
    const { f, port, record, command, contributors } = await handoff();
    const stored = record.review;
    const review = stored.review;
    const altered = {
      "blocking finding": {
        ...stored,
        review: { ...review, findings: [blockingFinding] },
      },
      "foreign run and plan": {
        ...stored,
        runId: "another-run",
        review: { ...review, planRef: "another-plan" },
      },
      "card review": {
        ...stored,
        review: { ...review, scope: "card" as const },
      },
      "historical author": {
        ...stored,
        review: { ...review, reviewer: contributors[0]!.actor },
      },
      "missing advisory finding": {
        ...stored,
        review: { ...review, findings: [] },
      },
    }[change];
    // when both records agree on the invalid replacement
    port.ordinaryVerification.mockReturnValue({ ...record, review: altered });
    port.codeReview.mockReturnValue(altered);
    const result = await finishOrdinaryStage(command(), f.digest, port);
    // then the handoff cannot reach the writer
    expect(result.kind).toBe("rejected");
    expect(port.finish).not.toHaveBeenCalled();
  },
);

it("requires a current contributor inventory that retains the historical card author", async () => {
  // given a complete handoff but an unverifiable contributor inventory
  const { f, port, command, contributors } = await handoff();
  const author = contributors[0]!;
  // when the current inventory is missing or replaces the actual historical author
  for (const inventory of [
    null,
    [{ ...author, attemptId: "different-worker" }],
  ]) {
    port.contributors.mockReturnValue(inventory);
    expect((await finishOrdinaryStage(command(), f.digest, port)).kind).toBe(
      "rejected",
    );
  }
  // then neither current inventory can authorize a write
  expect(port.finish).not.toHaveBeenCalled();
});

it.each(["ready", "accept"] as const)(
  "requires the exact settled stage review at %s",
  async (action) => {
    // given the stage was verified with an independently reserved and settled review
    const { f, port, record, command, acceptCommand } = await handoff();
    if (action === "accept") {
      expect((await finishOrdinaryStage(command(), f.digest, port)).kind).toBe(
        "ready",
      );
      const { expectedVersion, authority, acceptance } = acceptCommand();
      port.authenticatedAcceptance.mockReturnValue({
        runId: f.owner.runId,
        version: expectedVersion,
        authority,
        attestation: acceptance,
      });
    }
    const request = action === "ready" ? command() : acceptCommand();
    const before = f.run();
    const position = port.verificationPosition();
    const writes = port.finish.mock.calls.length;
    const { attemptId } = record.review.review;
    const reservation = port.ordinaryReview(attemptId)!;
    const settlement = port.ordinaryReviewSettlement(attemptId)!;

    // when trusted lookups lose the binding or substitute an otherwise valid record
    const { jvmReview: _binding, ...unbound } = record;
    expect(
      (
        await finishOrdinaryStage(request, f.digest, {
          ...port,
          ordinaryVerification: () => unbound,
        })
      ).kind,
    ).toBe("rejected");
    port.ordinaryReview.mockReturnValueOnce(null);
    expect((await finishOrdinaryStage(request, f.digest, port)).kind).toBe(
      "rejected",
    );
    port.ordinaryReviewSettlement.mockReturnValueOnce(null);
    expect((await finishOrdinaryStage(request, f.digest, port)).kind).toBe(
      "rejected",
    );
    port.ordinaryReviewSettlement.mockReturnValueOnce({
      ...settlement,
      intent: { ...settlement.intent, eventId: "other-settlement-event" },
    });
    expect((await finishOrdinaryStage(request, f.digest, port)).kind).toBe(
      "rejected",
    );
    port.ordinaryReview.mockReturnValueOnce({
      ...reservation,
      intent: { ...reservation.intent, eventId: "other-reservation-event" },
    });
    expect((await finishOrdinaryStage(request, f.digest, port)).kind).toBe(
      "rejected",
    );

    // then neither the run nor its current verification advances
    expect(port.finish).toHaveBeenCalledTimes(writes);
    expect(f.run()).toEqual(before);
    expect(port.verificationPosition()).toEqual(position);
  },
);
