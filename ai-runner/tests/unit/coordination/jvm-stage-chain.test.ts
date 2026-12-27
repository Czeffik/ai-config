import { expect, it } from "vitest";
import {
  ordinaryCheckProof,
  ordinaryCheckerMayStart,
  reserveOrdinaryCheck,
  recordOrdinaryCheck,
  type OrdinaryCheckSubject,
  type OrdinaryRetryDecision,
} from "../../../src/domain/coordination/ordinary-checks.js";
import {
  machineReceipt,
  type JvmBuildFacts,
} from "../../../src/domain/evidence.js";
import { jvmReceiptFixture } from "../../fixtures/jvm-contracts.js";
import { jvmChainFixture } from "../delivery/jvm-links-fixture.js";
import { jvmOrdinaryChecks } from "./jvm-ordinary-check-fixture.js";

function stageFixture() {
  const f = jvmOrdinaryChecks();
  const { link, historical } = jvmChainFixture();
  const subject: OrdinaryCheckSubject = {
    ...f.subject,
    phase: "ordinary-stage",
    origin: null,
    clean: true,
    sourceId: "committed-stage",
    generation: 6,
    head: link.commit,
    tree: link.candidate,
    ref: f.profile.target.branch,
  };
  const facts: JvmBuildFacts = {
    ...f.facts,
    phase: subject.phase,
    generation: subject.generation,
    sourceId: subject.sourceId,
    head: link.commit,
    source: {
      kind: "verified-commit",
      revision: link.commit,
      abbreviatedRevision: "ccccccc",
      revisionCount: 21,
    },
  };
  const mainTip = f.profile.target.mainTip;
  const taskHead = subject.head;
  f.updateRun({
    subject,
    links: [link],
    phase: "checking",
    target: {
      owner: f.owner,
      pin: null,
      observedVersion: f.run().version,
      branches: {
        repository: f.owner.repository,
        taskRef: "refs/heads/" + subject.ref,
        taskHead,
        mainRef: "refs/heads/main",
        mainTip,
      },
      ancestors: { taskHead, mainTip, base: mainTip },
    },
  });
  f.port.ordinaryJvmBuildFacts.mockReturnValue(facts);
  const port = { ...f.port, ...historical };
  const request = { ...f.request(), subject, recipeId: "stage-build" };
  function observe(passed: boolean) {
    const done = f.observe(passed);
    const { cardId: _card, ...base } = jvmReceiptFixture();
    f.updateExecution({
      subject,
      receipt: machineReceipt.parse({
        ...base,
        id: passed ? "stage-pass" : "stage-failure",
        attemptId: done.attemptId,
        planRef: f.owner.planRef,
        runId: f.owner.runId,
        scope: "stage",
        recipeId: request.recipeId,
        candidateKind: "head",
        candidate: link.commit,
        source: facts.source,
        artifact: { ...base.artifact, applicationVersion: "1.21.ccccccc" },
        ...(passed
          ? {}
          : { passed, completion: { kind: "exited", exitCode: 1 } }),
      }),
    });
    return done;
  }
  return { f, facts, port, request, observe };
}

it("binds stage coverage to the committed tip and the independently verified card history", async () => {
  // given a card built at a parent and a final stage built at its child
  const { f, port, request, observe, facts } = stageFixture();
  const missingHistory = { ...port, jvmCardProof: () => null };
  // when the original check intent cannot be verified, no reservation is requested
  expect(
    (await reserveOrdinaryCheck(request, f.digest, missingHistory)).kind,
  ).toBe("rejected");
  expect(port.reserve).not.toHaveBeenCalled();
  expect(await reserveOrdinaryCheck(request, f.digest, port)).toMatchObject({
    kind: "reserved",
  });
  expect((await recordOrdinaryCheck(observe(true), port, f.digest)).kind).toBe(
    "recorded",
  );
  // then both independent observations are required again when consuming coverage
  const version = f.run().version;
  expect(
    ordinaryCheckProof(f.owner, version, f.digest, port)?.proof.jvmBuild,
  ).toEqual(facts);
  expect(
    ordinaryCheckProof(f.owner, version, f.digest, missingHistory),
  ).toBeNull();
  port.ordinaryJvmBuildFacts.mockReturnValue(f.facts);
  expect(ordinaryCheckProof(f.owner, version, f.digest, port)).toBeNull();
});

it("requires a fresh owner decision for the same failed stage and commit before retrying", async () => {
  // given a failure against the exact stage commit
  const { f, port, request, observe, facts } = stageFixture();
  expect(await reserveOrdinaryCheck(request, f.digest, port)).toMatchObject({
    kind: "reserved",
  });
  expect((await recordOrdinaryCheck(observe(false), port, f.digest)).kind).toBe(
    "recorded",
  );
  expect(f.gate()?.failures).toHaveLength(1);
  const retry: OrdinaryRetryDecision = {
    id: "retry-decision",
    actor: request.authority.actor,
    proofId: "owner-proof",
    subject: request.subject,
    failureReceiptId: "stage-failure",
    attemptId: "new-stage-check",
    expectedVersion: f.run().version,
  };
  const next = {
    ...request,
    attemptId: retry.attemptId,
    eventId: "retry",
    expectedVersion: retry.expectedVersion,
    retry,
  };
  // when the decision is absent or the independently observed version source changes
  expect((await reserveOrdinaryCheck(next, f.digest, port)).kind).toBe(
    "rejected",
  );
  const authorized = { ...port, retryDecision: () => retry };
  port.ordinaryJvmBuildFacts.mockReturnValue({
    ...facts,
    source: { ...facts.source, revisionCount: 22 },
  });
  expect((await reserveOrdinaryCheck(next, f.digest, authorized)).kind).toBe(
    "rejected",
  );
  // then only the exact authorized retry can clear the failure
  expect(port.reserve).toHaveBeenCalledTimes(1);
  port.ordinaryJvmBuildFacts.mockReturnValue(facts);
  expect((await reserveOrdinaryCheck(next, f.digest, authorized)).kind).toBe(
    "reserved",
  );
  expect(
    (await recordOrdinaryCheck(observe(true), authorized, f.digest)).kind,
  ).toBe("recorded");
  expect(f.gate()?.failures).toHaveLength(0);
  expect(
    ordinaryCheckProof(f.owner, f.run().version, f.digest, authorized)?.proof
      .jvmBuild,
  ).toEqual(facts);
});

it("rechecks the original JVM card history at final checker start", async () => {
  // given a reservation made with a valid chain
  const { f, port, request, facts } = stageFixture();
  const result = await reserveOrdinaryCheck(request, f.digest, port);
  if (result.kind !== "reserved") throw Error("No stage reservation");
  const starts = (source: typeof port) =>
    ordinaryCheckerMayStart(result.attempt, f.checkerObservation(), {
      digest: f.digest,
      source,
    });
  // when the evidence for the card disappears after reservation
  expect(starts(port)).toBe(true);
  expect(starts({ ...port, jvmCardProof: () => null })).toBe(false);
  // then restoring history cannot authorize an identical tree at a new commit
  const head = "d".repeat(40);
  port.ordinaryJvmBuildFacts.mockReturnValue({
    ...facts,
    head,
    source: { ...facts.source, revision: head, abbreviatedRevision: "ddddddd" },
  });
  expect(starts(port)).toBe(false);
});
