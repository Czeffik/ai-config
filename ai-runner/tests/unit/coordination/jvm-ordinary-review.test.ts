import { expect, it, vi } from "vitest";
import {
  decideOrdinaryReview,
  recordOrdinaryReview,
  recordOrdinaryVerification,
  reserveOrdinaryReview,
} from "../../../src/domain/coordination/ordinary-delivery.js";
import { reviewReceipt } from "../../../src/domain/delivery/review-binding.js";
import { jvmOrdinaryReviewFixture } from "./jvm-ordinary-review-fixture.js";

it.each(["card", "stage"] as const)(
  "reserves and settles an independent JVM %s review with the current proof",
  async (scope) => {
    // given an independently settled passing checker and a current approved plan
    const { f, port, facts, reserveRequest, resultRequest, reviewFacts } =
      await jvmOrdinaryReviewFixture(scope);
    const request = reserveRequest();
    // when the reservation uses the exact current evidence
    expect(decideOrdinaryReview(request, f.digest, port).kind).toBe("eligible");
    expect(await reserveOrdinaryReview(request, f.digest, port)).toMatchObject({
      kind: "reserved",
    });
    // then a renewed read at settlement keeps the same sealed build
    expect(
      await recordOrdinaryReview(resultRequest(), f.digest, reviewFacts, port),
    ).toMatchObject({ kind: "passed" });
    expect(port.recordReview).toHaveBeenCalledTimes(1);
    expect(port.recordReview.mock.calls[0]?.[0].subject.jvmBuild).toEqual(
      facts,
    );
  },
);

it("records stage verification only from the exact passing review and checked commit", async () => {
  // given a completed stage review and a distinct tree and HEAD
  const {
    f,
    port,
    reserveRequest,
    resultRequest,
    stageRequest,
    reviewFacts,
    facts,
    settled,
    verification,
  } = await jvmOrdinaryReviewFixture("stage");
  expect(
    (await reserveOrdinaryReview(reserveRequest(), f.digest, port)).kind,
  ).toBe("reserved");
  expect(
    (await recordOrdinaryReview(resultRequest(), f.digest, reviewFacts, port))
      .kind,
  ).toBe("passed");
  const request = stageRequest();
  // when the separate review settlement is unavailable
  expect(
    (
      await recordOrdinaryVerification(request, f.digest, {
        ...port,
        ordinaryReviewSettlement: () => null,
      })
    ).kind,
  ).toBe("rejected");
  const wrongHead = "d".repeat(40);
  port.ordinaryJvmBuildFacts.mockReturnValueOnce({
    ...facts,
    head: wrongHead,
    source: {
      ...facts.source,
      revision: wrongHead,
      abbreviatedRevision: "ddddddd",
    },
  });
  expect((await recordOrdinaryVerification(request, f.digest, port)).kind).toBe(
    "rejected",
  );
  expect(
    (
      await recordOrdinaryVerification(request, f.digest, {
        ...port,
        jvmCardProof: () => null,
      })
    ).kind,
  ).toBe("rejected");
  const result = settled()!;
  const mismatchedResult = {
    ...result,
    intent: { ...result.intent, disposition: "pause" as const },
  };
  port.ordinaryReviewSettlement.mockReturnValueOnce(mismatchedResult);
  expect((await recordOrdinaryVerification(request, f.digest, port)).kind).toBe(
    "rejected",
  );
  expect(port.recordVerification).not.toHaveBeenCalled();
  // then the current settlement authorizes a verification of the committed tip
  expect((await recordOrdinaryVerification(request, f.digest, port)).kind).toBe(
    "verified",
  );
  expect(verification()?.verification).toMatchObject({
    head: request.observedHead,
    candidate: request.observedTree,
  });
  expect(verification()?.proof.jvmBuild?.head).toBe(request.observedHead);
  expect(request.observedHead).not.toBe(request.observedTree);
  expect((await recordOrdinaryVerification(request, f.digest, port)).kind).toBe(
    "rejected",
  );
  expect(port.recordVerification).toHaveBeenCalledTimes(1);
});

it.each(["another run and plan", "a blocking finding"])(
  "keeps the validated stage receipt when a second lookup would return %s",
  async (change) => {
    // given a settled passing review of the exact stage
    const {
      f,
      port,
      reserveRequest,
      resultRequest,
      stageRequest,
      reviewFacts,
    } = await jvmOrdinaryReviewFixture("stage");
    expect(
      (await reserveOrdinaryReview(reserveRequest(), f.digest, port)).kind,
    ).toBe("reserved");
    expect(
      (await recordOrdinaryReview(resultRequest(), f.digest, reviewFacts, port))
        .kind,
    ).toBe("passed");
    const request = stageRequest();
    const passed = reviewReceipt.parse(port.codeReview());
    const replacement =
      change === "another run and plan"
        ? {
            ...passed,
            runId: "another-run",
            review: { ...passed.review, planRef: "another-plan" },
          }
        : {
            ...passed,
            review: {
              ...passed.review,
              findings: [
                {
                  id: "blocking-finding",
                  location: "build.gradle",
                  severity: "must-fix",
                  priority: "major",
                  rule: "Exact checked head",
                  trigger: "Stage review",
                  impact: "Blocks verification",
                  evidence: ["Unreviewed source"],
                  reproduction: "Inspect the build",
                  expectedResolution: "Review the source",
                },
              ],
            },
          };
    const codeReview = vi
      .fn((_id: string) => replacement)
      .mockReturnValueOnce(passed);
    // when the same lookup key has a different second observation
    expect(
      (
        await recordOrdinaryVerification(request, f.digest, {
          ...port,
          codeReview,
        })
      ).kind,
    ).toBe("verified");
    // then the guard receives the exact receipt that established eligibility
    expect(port.recordVerification.mock.calls[0]?.[0].record.review).toEqual(
      passed,
    );
    expect(codeReview).toHaveBeenCalledExactlyOnceWith(request.review.id);
  },
);

it("rejects an absent, newer or changed JVM approval before reserving a review", async () => {
  // given settled checker evidence and the exact observed review version
  const { f, port, reserveRequest } = await jvmOrdinaryReviewFixture("card");
  const request = reserveRequest();
  const currentApproval = port.readCurrentApproval(f.owner.runId)!;
  // when independent approval is missing or comes from an unrelated snapshot
  const { readCurrentApproval: _reader, ...noApproval } = port;
  const elsewhere = {
    ...currentApproval,
    facts: {
      ...currentApproval.facts,
      review: {
        ...currentApproval.facts.review,
        stateVersion: request.expectedVersion + 1,
      },
    },
  };
  const altered = {
    ...currentApproval,
    state: { ...currentApproval.state, head: "d".repeat(40) },
  };
  for (const source of [
    noApproval,
    { ...port, readCurrentApproval: () => elsewhere },
    { ...port, readCurrentApproval: () => altered },
  ]) {
    expect((await reserveOrdinaryReview(request, f.digest, source)).kind).toBe(
      "rejected",
    );
  }
  // then none of those observations can reach the reservation writer
  expect(port.reserveReview).not.toHaveBeenCalled();
});

it("requires current Git and check custody at both review boundaries", async () => {
  // given a card with one passing independently settled receipt
  const {
    f,
    port,
    facts,
    current,
    reserveRequest,
    resultRequest,
    reviewFacts,
  } = await jvmOrdinaryReviewFixture("card");
  const request = reserveRequest();
  // when the receipt or sealed generation is substituted
  const changedReceipts = [
    { ...request.checkReceipts[0], id: "foreign-receipt" },
  ];
  expect(
    (
      await reserveOrdinaryReview(
        { ...request, checkReceipts: changedReceipts },
        f.digest,
        port,
      )
    ).kind,
  ).toBe("rejected");
  const subject = current();
  port.currentSubject.mockReturnValueOnce({
    ...subject,
    jvmBuild: { ...subject.jvmBuild!, generation: facts.generation + 1 },
  });
  expect((await reserveOrdinaryReview(request, f.digest, port)).kind).toBe(
    "rejected",
  );
  expect(port.reserveReview).not.toHaveBeenCalled();
  expect((await reserveOrdinaryReview(request, f.digest, port)).kind).toBe(
    "reserved",
  );
  // then returned Git metadata and the reserved independent assignment must still match
  const result = resultRequest();
  port.ordinaryJvmBuildFacts.mockReturnValueOnce({
    ...facts,
    source: { ...facts.source, revisionCount: 22 },
  });
  expect(
    (await recordOrdinaryReview(result, f.digest, reviewFacts, port)).kind,
  ).toBe("rejected");
  const assignment = port.assignment()!;
  const changedAssignment = {
    ...port,
    assignment: () => ({ ...assignment, reviewer: "another-reviewer" }),
  };
  expect(
    (
      await recordOrdinaryReview(
        result,
        f.digest,
        reviewFacts,
        changedAssignment,
      )
    ).kind,
  ).toBe("rejected");
  expect(port.recordReview).not.toHaveBeenCalled();
  expect(
    (await recordOrdinaryReview(result, f.digest, reviewFacts, port)).kind,
  ).toBe("passed");
  expect(
    (await recordOrdinaryReview(result, f.digest, reviewFacts, port)).kind,
  ).toBe("rejected");
  expect(port.recordReview).toHaveBeenCalledTimes(1);
});

it("rejects a stale reservation when a competing writer advances the verified version", async () => {
  // given a review eligible at the independently observed version
  const { f, port, reserveRequest } = await jvmOrdinaryReviewFixture("card");
  const request = reserveRequest();
  const writer = port.reserveReview.getMockImplementation()!;
  port.reserveReview.mockImplementationOnce((intent) => {
    f.updateRun({ version: f.run().version + 1 });
    return writer(intent);
  });
  // when the version changes inside the writer guard
  expect(await reserveOrdinaryReview(request, f.digest, port)).toEqual({
    kind: "rejected",
    reason: "ordinary-check-state-conflict",
  });
  // then the competing transition wins and the stale attempt is never recorded
  expect(port.ordinaryReview(request.attemptId)).toBeNull();
  expect(port.reserveReview).toHaveBeenCalledTimes(1);
  expect(
    (await reserveOrdinaryReview(reserveRequest(), f.digest, port)).kind,
  ).toBe("reserved");
});

it.each(["must-fix", "should-fix"])(
  "holds a JVM stage with a %s finding",
  async (priority) => {
    // given a stage whose checker passed and whose reviewer reports a blocker
    const {
      f,
      port,
      reserveRequest,
      resultRequest,
      stageRequest,
      reviewFacts,
      settled,
    } = await jvmOrdinaryReviewFixture("stage");
    expect(
      (await reserveOrdinaryReview(reserveRequest(), f.digest, port)).kind,
    ).toBe("reserved");
    const blocker = {
      id: "finding",
      duplicateKey: "same-finding",
      scope: "stage",
      location: "build.gradle",
      origin: "independent-reviewer",
      priority,
      severity: "major",
      rule: "Exact checked head",
      trigger: "final review",
      impact: "Cannot accept delivery",
      evidence: "Wrong input",
      reproduction: "Inspect the build",
      resolution: "Repair the input",
    };
    // when the complete review is settled
    expect(
      await recordOrdinaryReview(
        resultRequest([blocker]),
        f.digest,
        reviewFacts,
        port,
      ),
    ).toMatchObject({ kind: "paused", reason: "stage-review-blocked" });
    // then the blocker remains in history and cannot be promoted
    expect(settled()?.intent.result.kind).toBe("blocked");
    expect(f.run().phase).toBe("paused");
    expect(
      (await recordOrdinaryVerification(stageRequest(), f.digest, port)).kind,
    ).toBe("rejected");
    expect(port.recordVerification).not.toHaveBeenCalled();
  },
);
