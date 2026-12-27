import { expect, it, vi } from "vitest";
import {
  finishOrdinaryStage,
  type OrdinaryFinishPort,
  type OrdinaryVerificationPosition,
  type OrdinaryVerificationRecord,
} from "../../../src/domain/coordination/ordinary-delivery.js";
import {
  ordinaryCheckProof,
  recordOrdinaryCheck,
  reserveOrdinaryCheck,
  type OrdinaryCheckSubject,
} from "../../../src/domain/coordination/ordinary-checks.js";
import { same } from "../../../src/domain/coordination/identity.js";
import {
  machineReceipt,
  type JvmBuildFacts,
} from "../../../src/domain/evidence.js";
import { jvmReceiptFixture } from "../../fixtures/jvm-contracts.js";
import { jvmChainFixture } from "../delivery/jvm-links-fixture.js";
import { jvmOrdinaryChecks } from "./jvm-ordinary-check-fixture.js";

async function handoff() {
  const f = jvmOrdinaryChecks();
  const { link, historical, proof: cardProof } = jvmChainFixture();
  const ref = f.profile.target.branch;
  const subject: OrdinaryCheckSubject = {
    owner: f.owner,
    phase: "ordinary-stage",
    origin: null,
    clean: true,
    sourceId: "committed-stage",
    generation: 6,
    head: link.commit,
    tree: link.candidate,
    ref,
  };
  const { head, tree } = subject;
  const build: JvmBuildFacts = {
    ...f.facts,
    phase: subject.phase,
    generation: subject.generation,
    sourceId: subject.sourceId,
    head,
    tree,
    source: {
      kind: "verified-commit",
      revision: head,
      abbreviatedRevision: head.slice(0, 7),
      revisionCount: 21,
    },
  };
  const mainTip = f.profile.target.mainTip;
  f.updateRun({
    subject,
    phase: "checking",
    links: [link],
    target: {
      owner: f.owner,
      observedVersion: f.run().version,
      branches: {
        repository: f.owner.repository,
        taskRef: `refs/heads/${ref}`,
        taskHead: head,
        mainRef: "refs/heads/main",
        mainTip,
      },
      pin: null,
      ancestors: { taskHead: head, mainTip, base: mainTip },
    },
  });
  f.port.ordinaryJvmBuildFacts.mockReturnValue(build);
  const source = { ...f.port, ...historical };
  const request = { ...f.request(), subject, recipeId: "stage-build" };
  const checked = await reserveOrdinaryCheck(request, f.digest, source);
  if (checked.kind !== "reserved") throw Error("No stage checker reserved");
  const done = f.observe();
  const { cardId: _card, ...raw } = jvmReceiptFixture();
  const receipt = machineReceipt.parse({
    ...raw,
    id: "stage-pass",
    attemptId: done.attemptId,
    planRef: f.owner.planRef,
    runId: f.owner.runId,
    scope: "stage",
    recipeId: request.recipeId,
    candidateKind: "head",
    candidate: head,
    source: build.source,
    artifact: {
      ...raw.artifact,
      applicationVersion: `1.21.${head.slice(0, 7)}`,
    },
  });
  f.updateExecution({ subject, receipt });
  if ((await recordOrdinaryCheck(done, source, f.digest)).kind !== "recorded")
    throw Error("No stage checker recorded");
  const passing = ordinaryCheckProof(
    f.owner,
    f.run().version,
    f.digest,
    source,
  );
  if (!passing?.proof.jvmBuild) throw Error("No verified JVM stage proof");
  f.updateRun({ phase: "verified", version: f.run().version + 2 });
  const verification = {
    id: "latest-stage-verification",
    runId: f.owner.runId,
    planRef: f.owner.planRef,
    head,
    candidate: tree,
  };
  const review: OrdinaryVerificationRecord["review"] = {
    kind: "code-review" as const,
    runId: f.owner.runId,
    cardId: null,
    head,
    workerAttemptId: null,
    workerGeneration: null,
    outcome: "passed" as const,
    review: {
      version: 1 as const,
      id: "recorded-stage-review",
      planRef: f.owner.planRef,
      attemptId: "independent-review-attempt",
      candidate: tree,
      reviewedRef: ref,
      scope: "stage" as const,
      worker: f.run().state.owner,
      reviewer: "independent-reviewer",
      findings: [],
    },
    checkReceipts: [receipt],
  };
  const record: OrdinaryVerificationRecord = {
    verification,
    proof: passing.proof,
    links: f.run().links,
    subject: {
      runId: f.owner.runId,
      planRef: f.owner.planRef,
      phase: "reviewed",
      cardId: null,
      head,
      candidate: tree,
      ref,
      worker: review.review.worker,
      workerAttemptId: null,
      workerGeneration: null,
      correctionAttemptId: null,
      reviewAttemptId: review.review.attemptId,
      reviewId: review.review.id,
      checkReceipts: [receipt],
      jvmBuild: passing.proof.jvmBuild,
    },
    review,
    recordedVersion: f.run().version,
    eventId: "verified-event",
  };
  let position: OrdinaryVerificationPosition = {
    currentId: verification.id,
    readyId: null,
  };
  const port = {
    ...source,
    contributors: vi.fn((): unknown => cardProof.contributors),
    ordinaryReview: () => null,
    ordinaryVerification: vi.fn((id: string) =>
      id === verification.id ? record : null,
    ),
    verificationPosition: vi.fn(() => position),
    currentSubject: vi.fn(() => record.subject),
    codeReview: vi.fn(() => review),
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
          source.ordinaryJvmBuildFacts(f.run().subject),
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
    authority: request.authority,
    expectedVersion: f.run().version,
    phase: "verified" as const,
    observedHead: head,
    observedTree: tree,
    observedRef: ref,
    clean: true,
    action: "ready" as const,
    verification,
    acceptance: null,
    eventId: "handoff-event",
  });
  return { f, port, record, command, subject, build, cardProof };
}

it("ordinarily hands off only the complete current stage and exact authenticated owner decision", async () => {
  // given a complete checked and independently reviewed ordinary JVM stage
  const { f, port, record, command, subject, build, cardProof } =
    await handoff();
  const ready = command();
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
    ...record.subject,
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
  const acceptance = {
    version: 1 as const,
    kind: "acceptance" as const,
    id: "human-acceptance",
    planRef: ready.planRef,
    operator: ready.operator,
    head: ready.observedHead,
    verificationReceiptId: ready.verification.id,
  };
  const accept = {
    ...command(),
    phase: "ready" as const,
    action: "accept" as const,
    acceptance,
    eventId: "acceptance-event",
  };
  // when a caller fabricates a decision from the ready receipt or repeats the old version
  expect((await finishOrdinaryStage(accept, f.digest, port)).kind).toBe(
    "rejected",
  );
  port.authenticatedAcceptance.mockReturnValue({
    runId: f.owner.runId,
    version: accept.expectedVersion,
    authority: accept.authority,
    attestation: acceptance,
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
    expect.objectContaining({ contributors: cardProof.contributors }),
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
] as const)(
  "rejects a matching stored verification and current review with a %s",
  async (change) => {
    // given the stage verification and the live code review use the same receipt ID
    const { f, port, record, command, cardProof } = await handoff();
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
        review: { ...review, reviewer: cardProof.contributors[0]!.actor },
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
  const { f, port, command, cardProof } = await handoff();
  const author = cardProof.contributors[0]!;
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
