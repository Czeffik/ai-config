import { expect, it } from "vitest";
import {
  newCheckGate,
  prepareCheckAttempt,
} from "../../../src/domain/conflicts/checks.js";
import {
  ordinaryCheckerMayStart,
  ordinaryCheckProof,
  recordOrdinaryCheck,
  reserveOrdinaryCheck,
  type OrdinaryCheckSubject,
} from "../../../src/domain/coordination/ordinary-checks.js";
import { machineReceipt } from "../../../src/domain/evidence.js";
import { jvmReceiptFixture } from "../../fixtures/jvm-contracts.js";
import { jvmOrdinaryChecks } from "./jvm-ordinary-check-fixture.js";

it("reserves, promotes and recovers a card check with fresh approval and Git evidence at each version", async () => {
  // given: the approved card candidate is distinct from its verified parent
  const f = jvmOrdinaryChecks();
  const request = f.request();

  // when: requesting an exact reservation
  const reserved = await reserveOrdinaryCheck(request, f.digest, f.port);

  // then: the independent source is sealed and the intent carries the verified approval
  expect(reserved).toMatchObject({
    kind: "reserved",
    attempt: { jvmBuild: f.facts },
  });
  expect(f.port.reserve).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      expected: expect.objectContaining({
        verifiedApproval: {
          state: f.run().state,
          stateVersion: request.expectedVersion,
        },
      }),
    }),
  );
  if (reserved.kind !== "reserved") throw Error("No reserved JVM card check");

  // when: the independently verified start gate sees the reserved run
  const trusted = { digest: f.digest, source: f.port };
  expect(
    ordinaryCheckerMayStart(reserved.attempt, f.checkerObservation()),
  ).toBe(false);
  expect(
    ordinaryCheckerMayStart(reserved.attempt, f.checkerObservation(), trusted),
  ).toBe(true);
  const completed = f.observe();
  const recorded = await recordOrdinaryCheck(completed, f.port, f.digest);

  // then: the same seal and complete receipt promote the current card
  expect(recorded).toEqual({
    kind: "recorded",
    disposition: "passed",
    receiptId: "jvm-check-receipt",
  });
  expect(f.run().phase).toBe("checked");
  expect(f.port.record).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      expected: expect.objectContaining({
        verifiedApproval: {
          state: f.run().state,
          stateVersion: completed.expectedVersion,
        },
      }),
    }),
  );

  // when: the proof is needed at a subsequent run version
  f.updateRun({ version: f.run().version + 1 });
  const result = ordinaryCheckProof(f.owner, f.run().version, f.digest, f.port);

  // then: independently verified current approval and Git still bind the exact past record
  expect(result?.proof).toMatchObject({
    records: [f.record()],
    jvmBuild: f.facts,
  });
  expect(f.port.readCurrentApproval).toHaveBeenCalledTimes(4);
  expect(f.record()?.execution.receipt.candidate).toBe(f.subject.tree);
  expect(f.facts.source.revision).toBe(f.subject.head);
});

it.each([
  "missing approval",
  "missing Git",
  "wrong tree",
  "newer approval",
  "prior approval",
  "another plan state",
])("rejects reservation with %s before asking the writer", async (change) => {
  // given: the otherwise eligible card has exactly one invalid independent observation
  const f = jvmOrdinaryChecks();
  const version = f.run().version;
  const { state, facts } = f.currentApproval;
  if (change === "missing approval")
    f.port.readCurrentApproval.mockReturnValue(null);
  if (change === "missing Git")
    f.port.ordinaryJvmBuildFacts.mockReturnValue(null);
  if (change === "wrong tree")
    f.port.ordinaryJvmBuildFacts.mockReturnValue({
      ...f.facts,
      tree: "c".repeat(40),
    });
  if (change === "another plan state")
    f.port.readCurrentApproval.mockReturnValue({
      state: { ...state, revision: state.revision + 1 },
      facts,
    });
  if (change === "newer approval" || change === "prior approval")
    f.port.readCurrentApproval.mockReturnValue({
      state,
      facts: {
        ...facts,
        review: {
          ...facts.review,
          stateVersion: version + (change === "newer approval" ? 1 : -1),
        },
      },
    });

  // when: reserving the check
  const result = await reserveOrdinaryCheck(f.request(), f.digest, f.port);

  // then: no slot or reservation intent is created
  expect(result.kind).toBe("rejected");
  expect(f.port.reserve).not.toHaveBeenCalled();
  expect(f.gate()).toBeNull();
  expect(f.run().version).toBe(version);
});

it("reports a reservation conflict if the writer sees an advanced version", async () => {
  // given: the independent read succeeds and the writer races with a run update
  const f = jvmOrdinaryChecks();
  const request = f.request();
  const write = f.port.reserve.getMockImplementation()!;
  f.port.reserve.mockImplementationOnce((intent) => {
    f.updateRun({ version: f.run().version + 1 });
    return write(intent);
  });

  // when: reserving against the earlier verified version
  const first = await reserveOrdinaryCheck(request, f.digest, f.port);

  // then: the failed write leaves the gate empty
  expect(first).toEqual({
    kind: "rejected",
    reason: "ordinary-check-state-conflict",
  });
  expect(f.gate()).toBeNull();

  // when: fully refreshing the decision
  const second = await reserveOrdinaryCheck(f.request(), f.digest, f.port);

  // then: the independently observed new version can reserve
  expect(second.kind).toBe("reserved");
});

it.each([
  "missing digest",
  "missing approval",
  "newer approval",
  "missing Git",
  "changed revision count",
  "different generation",
])(
  "keeps the checker hold and requests no settlement with %s",
  async (change) => {
    // given: the check started with a sealed subject and a matching observation
    const f = jvmOrdinaryChecks();
    expect(
      (await reserveOrdinaryCheck(f.request(), f.digest, f.port)).kind,
    ).toBe("reserved");
    const completed = f.observe();
    if (change === "missing approval")
      f.port.readCurrentApproval.mockReturnValue(null);
    if (change === "newer approval") {
      const current = f.port.readCurrentApproval(f.owner.runId)!;
      f.port.readCurrentApproval.mockReturnValue({
        ...current,
        facts: {
          ...current.facts,
          review: {
            ...current.facts.review,
            stateVersion: completed.expectedVersion + 1,
          },
        },
      });
    }
    if (change === "missing Git")
      f.port.ordinaryJvmBuildFacts.mockReturnValue(null);
    if (change === "changed revision count")
      f.port.ordinaryJvmBuildFacts.mockReturnValue({
        ...f.facts,
        source: { ...f.facts.source, revisionCount: 21 },
      });
    if (change === "different generation")
      f.port.ordinaryJvmBuildFacts.mockReturnValue({
        ...f.facts,
        generation: f.facts.generation + 1,
      });

    // when: settling with an unverified current basis
    const before = f.run();
    const result = await recordOrdinaryCheck(
      completed,
      f.port,
      change === "missing digest" ? undefined : f.digest,
    );

    // then: the existing held attempt stays intact
    expect(result.kind).toBe("rejected");
    expect(f.port.record).not.toHaveBeenCalled();
    expect(f.run()).toBe(before);
    expect(f.gate()?.pending).toHaveLength(1);
  },
);

it("keeps a verified duplicate after losing authority and Git evidence", async () => {
  // given: an exact observation was already settled
  const f = jvmOrdinaryChecks();
  expect((await reserveOrdinaryCheck(f.request(), f.digest, f.port)).kind).toBe(
    "reserved",
  );
  const completed = f.observe();
  expect((await recordOrdinaryCheck(completed, f.port, f.digest)).kind).toBe(
    "recorded",
  );
  f.port.readCurrentApproval.mockClear().mockReturnValue(null);
  f.port.ordinaryJvmBuildFacts.mockClear().mockReturnValue(null);

  // when: replaying the observation
  const replay = await recordOrdinaryCheck(completed, f.port);

  // then: replay returns the settled receipt without authority to promote again
  expect(replay).toEqual({ kind: "duplicate", receiptId: "jvm-check-receipt" });
  expect(f.port.readCurrentApproval).not.toHaveBeenCalled();
  expect(f.port.ordinaryJvmBuildFacts).not.toHaveBeenCalled();
  expect(f.port.record).toHaveBeenCalledTimes(1);
  expect(
    ordinaryCheckProof(f.owner, f.run().version, f.digest, f.port),
  ).toBeNull();
});

it("keeps the hold when the settlement writer observes a later version", async () => {
  // given: another writer advances the run after the check decision
  const f = jvmOrdinaryChecks();
  expect((await reserveOrdinaryCheck(f.request(), f.digest, f.port)).kind).toBe(
    "reserved",
  );
  const completed = f.observe();
  const write = f.port.record.getMockImplementation()!;
  f.port.record.mockImplementationOnce((intent) => {
    f.updateRun({ version: f.run().version + 1 });
    return write(intent);
  });

  // when: settling against the previous version
  const first = await recordOrdinaryCheck(completed, f.port, f.digest);

  // then: the write conflicts without dropping the pending attempt
  expect(first).toEqual({
    kind: "rejected",
    reason: "ordinary-check-state-conflict",
  });
  expect(f.record()).toBeNull();
  expect(f.run().checkerEffect?.attemptId).toBe(completed.attemptId);
  expect(f.gate()?.pending).toHaveLength(1);

  // when: the same observation is independently reverified at the current run version
  const refreshed = { ...completed, expectedVersion: f.run().version };
  const second = await recordOrdinaryCheck(refreshed, f.port, f.digest);

  // then: the exact held attempt can be settled
  expect(second).toMatchObject({ kind: "recorded", disposition: "passed" });
  expect(f.record()?.recordedVersion).toBe(refreshed.expectedVersion + 1);
});

it("rejects a passing receipt for a different card tree", async () => {
  // given: the checker observation contains an otherwise valid receipt for a different tree
  const f = jvmOrdinaryChecks();
  expect((await reserveOrdinaryCheck(f.request(), f.digest, f.port)).kind).toBe(
    "reserved",
  );
  const completed = f.observe();
  f.updateExecution({
    receipt: machineReceipt.parse({
      ...jvmReceiptFixture(),
      runId: f.owner.runId,
      planRef: f.owner.planRef,
      attemptId: completed.attemptId,
      candidate: "d".repeat(40),
    }),
  });

  // when: submitting the observation
  const result = await recordOrdinaryCheck(completed, f.port, f.digest);

  // then: the result cannot attest the sealed source
  expect(result).toEqual({
    kind: "rejected",
    reason: "ordinary-check-observation-unverified",
  });
  expect(f.port.record).not.toHaveBeenCalled();
});

it("recovers no passing proof when live source metadata diverges", async () => {
  // given: a valid card check settled and its current Git observation changed
  const f = jvmOrdinaryChecks();
  expect((await reserveOrdinaryCheck(f.request(), f.digest, f.port)).kind).toBe(
    "reserved",
  );
  expect((await recordOrdinaryCheck(f.observe(), f.port, f.digest)).kind).toBe(
    "recorded",
  );
  f.port.ordinaryJvmBuildFacts.mockReturnValue({
    ...f.facts,
    source: { ...f.facts.source, abbreviatedRevision: "aaaaaaaa" },
  });

  // when: acquiring proof for a later gate
  const result = ordinaryCheckProof(f.owner, f.run().version, f.digest, f.port);

  // then: the sealed receipt stays historical without qualifying as current proof
  expect(result).toBeNull();
  expect(f.record()?.execution.receipt.passed).toBe(true);
});

it("promotes a verified failed card receipt to a correction trigger", async () => {
  // given: the real receipt matches the approved attempt but records nonzero exit
  const f = jvmOrdinaryChecks();
  expect((await reserveOrdinaryCheck(f.request(), f.digest, f.port)).kind).toBe(
    "reserved",
  );

  // when: settling the failed execution
  const completed = f.observe(false);
  const result = await recordOrdinaryCheck(completed, f.port, f.digest);

  // then: the card can be corrected and has no current pass
  expect(result).toMatchObject({ kind: "recorded", disposition: "correction" });
  expect(f.run().phase).toBe("fixing");
  expect(f.gate()).toMatchObject({
    current: [],
    failures: [{ receiptId: "jvm-check-receipt" }],
  });
  expect(
    ordinaryCheckProof(f.owner, f.run().version, f.digest, f.port),
  ).toBeNull();
});

it("rejects a pending stage at a commit without the required card chain", () => {
  // given: a stage attempt sealed an independently observed source and final tree
  const f = jvmOrdinaryChecks();
  const head = "c".repeat(40);
  const subject: OrdinaryCheckSubject = {
    ...f.subject,
    head,
    ref: f.profile.target.branch,
    clean: true,
    phase: "ordinary-stage",
    origin: null,
  };
  const facts = {
    ...f.facts,
    phase: subject.phase,
    head,
    source: {
      ...f.facts.source,
      kind: "verified-commit" as const,
      revision: head,
      abbreviatedRevision: "ccccccc",
    },
  };
  const recipe = f.profile.checks.find((entry) => entry.scope === "stage")!;
  const attempt = prepareCheckAttempt(
    "stage-attempt",
    f.run().version,
    subject,
    recipe,
    f.profile.checker,
    null,
    facts,
  );
  if (!attempt) throw Error("No prepared stage check");
  f.updateRun({
    subject,
    version: attempt.reservedVersion,
    target: {
      owner: f.owner,
      observedVersion: attempt.reservedVersion,
      branches: {
        repository: f.owner.repository,
        taskRef: "refs/heads/task",
        taskHead: head,
        mainRef: "refs/heads/main",
        mainTip: f.profile.target.mainTip,
      },
      pin: null,
      ancestors: {
        taskHead: head,
        mainTip: f.profile.target.mainTip,
        base: f.profile.target.mainTip,
      },
    },
  });
  const run = f.run();
  const target = {
    ...run.target!.branches,
    pin: null,
    history: { baseline: run.state.head, links: [] },
  };
  const pending = { ...attempt, target };
  const checker = {
    run,
    gate: { ...newCheckGate(subject), pending: [pending] },
  };
  f.port.ordinaryJvmBuildFacts.mockReturnValue(facts);
  const trusted = { digest: f.digest, source: f.port };

  // then the independently observed commit alone cannot establish card history
  expect(ordinaryCheckerMayStart(pending, checker, trusted)).toBe(false);
});
