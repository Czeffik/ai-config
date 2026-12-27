import { describe, expect, it } from "vitest";
import {
  isApprovedPlan,
  planSnapshot,
} from "../../../src/domain/delivery/approval.js";
import { prepareCardCommit } from "../../../src/domain/delivery/evidence.js";
import { recoverInterruptedCommit } from "../../../src/domain/delivery/recovery.js";
import { jvmCommitFixture } from "./jvm-commit-fixture.js";

const invalidState = { kind: "rejected", reason: "invalid-state" };
const reconciliationRequired = {
  kind: "paused",
  reason: "reconciliation-required",
};
const otherCommit = "f".repeat(40);

const operation = [
  "prepare card commit",
  "recover interrupted commit",
] as const;

function commitDecision(
  fixture: ReturnType<typeof jvmCommitFixture>,
  name: (typeof operation)[number],
) {
  const { prepare, preparePort, recover, recoverPort } = fixture;
  if (name === "prepare card commit") {
    const { readCurrentApproval: _reader, ...withoutApproval } = preparePort;
    return {
      command: prepare,
      port: preparePort,
      run: (raw: unknown = prepare, useApproval = true) =>
        prepareCardCommit(raw, useApproval ? preparePort : withoutApproval),
      success: "prepared",
      conflict: "rejected",
    };
  }
  const { readCurrentApproval: _reader, ...withoutApproval } = recoverPort;
  return {
    command: recover,
    port: recoverPort,
    run: (raw: unknown = recover, useApproval = true) =>
      recoverInterruptedCommit(
        raw,
        useApproval ? recoverPort : withoutApproval,
      ),
    success: "recorded",
    conflict: "paused",
  };
}

it("requires a version and the actual active snapshot at the shared JVM approval gate", () => {
  // given: an independently verified JVM plan approval and its snapshot
  const { prepare, preparePort } = jvmCommitFixture();
  const snapshot = planSnapshot(prepare.state)!;
  const { expectedVersion: _version, ...withoutVersion } = prepare;

  // when: the effect omits its version or substitutes the plan's active entry
  expect(isApprovedPlan(snapshot, withoutVersion, preparePort)).toBe(false);
  expect(preparePort.readCurrentApproval).not.toHaveBeenCalled();
  const detached = { ...snapshot, active: structuredClone(snapshot.active) };
  expect(isApprovedPlan(detached, prepare, preparePort)).toBe(false);

  // then: the actual complete snapshot and expected version satisfy the gate
  expect(isApprovedPlan(snapshot, prepare, preparePort)).toBe(true);
});

describe.each(operation)("%s", (name) => {
  it("holds without independent approval or with a different current actor", async () => {
    // given: the command has a stored approval but no trusted approval reader
    const fixture = jvmCommitFixture();
    const { command, port, run } = commitDecision(fixture, name);

    // when: a command tries to supply its own approval lookup
    expect(await run(command, false)).toEqual(invalidState);
    expect(
      await run(
        { ...command, readCurrentApproval: port.readCurrentApproval },
        false,
      ),
    ).toMatchObject({
      kind: "rejected",
      reason: "invalid-command",
    });

    // then: a valid historical approval also cannot authorize a different actor
    const unauthorized = {
      ...command,
      authority: { ...command.authority, actor: "other-owner" },
    };
    expect(await run(unauthorized)).toEqual(invalidState);
    expect(port.jvmCardProof).not.toHaveBeenCalled();
    expect(port.apply).not.toHaveBeenCalled();
  });

  it("rejects an approval from another version before any write and admits a refreshed decision", async () => {
    // given: a state transition changed the version while retaining the approved plan
    const fixture = jvmCommitFixture();
    const { command, port, run, success } = commitDecision(fixture, name);
    const { currentApproval } = fixture;
    const advancedVersion = command.expectedVersion + 1;
    port.readCurrentApproval.mockReturnValue({
      ...currentApproval,
      facts: {
        ...currentApproval.facts,
        review: {
          ...currentApproval.facts.review,
          stateVersion: advancedVersion,
        },
      },
    });

    // when: the effect is still bound to the earlier version
    expect(await run()).toEqual(invalidState);
    expect(port.readCurrentApproval).toHaveBeenCalledExactlyOnceWith(
      fixture.runId,
    );
    expect(port.jvmCardProof).not.toHaveBeenCalled();
    expect(port.apply).not.toHaveBeenCalled();

    // then: a fresh command can guard a write against that exact version and plan state
    const refreshed = { ...command, expectedVersion: advancedVersion };
    expect(await run(refreshed)).toMatchObject({ kind: success });
    expect(port.readCurrentApproval).toHaveBeenCalledTimes(2);
    expect(port.apply).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        expectedVersion: advancedVersion,
        state: currentApproval.state,
        approvalProofId: fixture.active.approval!.proofId,
        planReviewId: fixture.active.review!.receiptId,
      }),
    );
  });

  it("preserves a CAS conflict when a writer advances the state after the approval read", async () => {
    // given: the trusted lookup read the expected version before the store advanced
    const fixture = jvmCommitFixture();
    const { command, port, run, conflict } = commitDecision(fixture, name);
    let storedVersion = command.expectedVersion;
    const recorded: string[] = [];
    port.readCurrentApproval.mockImplementationOnce((runId) => {
      const current = fixture.context.readCurrentApproval(runId);
      storedVersion += 1;
      return current;
    });
    port.apply.mockImplementationOnce(
      async (intent: { expectedVersion: number; eventId: string }) => {
        if (intent.expectedVersion !== storedVersion)
          return { kind: "conflict" };
        recorded.push(intent.eventId);
        return { kind: "recorded" };
      },
    );

    // when: the decision requests the guarded write
    expect(await run()).toEqual({ kind: conflict, reason: "state-conflict" });
    // then: the requested guard retains the original app version and writes no event
    expect(port.readCurrentApproval).toHaveBeenCalledExactlyOnceWith(
      fixture.runId,
    );
    expect(port.apply).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        expectedVersion: command.expectedVersion,
        state: fixture.currentApproval.state,
      }),
    );
    expect(recorded).toEqual([]);
  });
});

it("prepares the original independently verified reviewed candidate at its task parent", async () => {
  // given: Git and the settled checks supply the exact seal in the reviewed subject
  const { prepare, preparePort, pending, pendingFacts, currentApproval } =
    jvmCommitFixture();
  const before = structuredClone(prepare.state);
  preparePort.jvmCardProof.mockImplementationOnce(pending.jvmCardProof!);
  preparePort.jvmCardProof.mockImplementation(() => null);

  // when: preparing the candidate from a single live proof read
  expect(await prepareCardCommit(prepare, preparePort)).toEqual({
    kind: "prepared",
    planRef: prepare.planRef,
    eventId: prepare.eventId,
    evidenceIds: [prepare.checkReceipts[0]!.id, prepare.review.id],
  });

  // then: the guarded intent carries the same trusted plan and independently bound seal
  expect(preparePort.jvmCardProof).toHaveBeenCalledExactlyOnceWith({
    kind: "prepare",
    runId: prepare.intent.runId,
    planRef: prepare.planRef,
    cardId: prepare.intent.cardId,
    integrationId: prepare.integrationId,
  });
  expect(preparePort.currentSubject).toHaveBeenCalledOnce();
  expect(preparePort.apply).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      state: currentApproval.state,
      expectedVersion: prepare.expectedVersion,
      observedHead: prepare.intent.parent,
      subject: pendingFacts.reviewedSubject,
      jvmProof: pendingFacts,
    }),
  );
  const [guarded] = preparePort.apply.mock.calls[0]!;
  expect(Object.isFrozen(guarded.state)).toBe(true);
  expect(prepare.state).toEqual(before);
});

it("refuses a live subject that reuses a passing receipt from another JVM source seal", async () => {
  // given: identical review, candidate and checks, but a different source generation
  const { prepare, preparePort, pendingFacts } = jvmCommitFixture();
  const { reviewedSubject } = pendingFacts;
  preparePort.currentSubject.mockReturnValue({
    ...reviewedSubject,
    jvmBuild: {
      ...pendingFacts.git.build,
      generation: pendingFacts.git.build.generation + 1,
    },
  });

  // when: the live subject is compared with independently verified candidate facts
  expect(await prepareCardCommit(prepare, preparePort)).toEqual(invalidState);
  // then: validation used one read and produced no reservation
  expect(preparePort.jvmCardProof).toHaveBeenCalledOnce();
  expect(preparePort.apply).not.toHaveBeenCalled();
});

it("requires independent JVM Git evidence for preparation", async () => {
  // given: a reviewed subject supplies its seal but the independent lookup cannot confirm the live candidate
  const { prepare, preparePort, pendingFacts, recoveredFacts } =
    jvmCommitFixture();
  for (const observation of [
    null,
    recoveredFacts,
    { ...pendingFacts, git: { ...pendingFacts.git, taskHead: otherCommit } },
    { ...pendingFacts, git: { ...pendingFacts.git, clean: false } },
  ]) {
    preparePort.jvmCardProof.mockReturnValueOnce(observation);
    // when: preparing at the unverified candidate
    expect(await prepareCardCommit(prepare, preparePort)).toEqual(invalidState);
  }
  // then: the stored subject cannot substitute its own build seal for a verified one
  expect(preparePort.apply).not.toHaveBeenCalled();
});

it("recovers exactly the durable commit at the independently observed clean child tip", async () => {
  // given: the exact durable intent survived and the committed child is present
  const { prepare, preparePort, recover, recoverPort, recoveredFacts, proof } =
    jvmCommitFixture();
  preparePort.apply.mockImplementationOnce(async (intent) => {
    recoverPort.pendingCommit.mockReturnValueOnce({
      proof: intent.proof,
      jvmBuild: intent.jvmProof?.git.build,
    });
    return { kind: "recorded" };
  });
  expect(await prepareCardCommit(prepare, preparePort)).toMatchObject({
    kind: "prepared",
  });

  // when: settling that same intent
  expect(await recoverInterruptedCommit(recover, recoverPort)).toEqual({
    kind: "recorded",
    planRef: recover.planRef,
    eventId: recover.eventId,
    commit: recover.intent.commit,
  });

  // then: the only requested effect is recording the existing child with its original build proof
  expect(recoverPort.pendingCommit).toHaveBeenCalledExactlyOnceWith(
    recover.intent.runId,
    recover.planRef,
    recover.intent.cardId,
  );
  expect(recoverPort.jvmCardProof).toHaveBeenCalledExactlyOnceWith({
    kind: "recover",
    runId: recover.intent.runId,
    planRef: recover.planRef,
    cardId: recover.intent.cardId,
    integrationId: proof.link.id,
  });
  expect(recoverPort.apply).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      intent: proof.intent,
      proof,
      observed: recoveredFacts.git.observed,
      jvmProof: recoveredFacts,
    }),
  );
  // and: a repeat after that pending intent is cleared cannot record it again
  recoverPort.pendingCommit.mockReturnValueOnce(null);
  expect(await recoverInterruptedCommit(recover, recoverPort)).toEqual(
    reconciliationRequired,
  );
  expect(recoverPort.apply).toHaveBeenCalledOnce();
});

it("holds recovery for an absent proof, divergent tip or mismatched child observation", async () => {
  // given: the command claims the same expected child
  const { recover, recoverPort, pendingFacts, recoveredFacts } =
    jvmCommitFixture();
  const { git } = recoveredFacts;

  // when: the independent Git proof cannot verify that child as the clean tip
  for (const observation of [
    null,
    pendingFacts,
    { ...recoveredFacts, git: { ...git, taskHead: otherCommit } },
    {
      ...recoveredFacts,
      git: { ...git, observed: { ...git.observed, clean: false } },
    },
    {
      ...recoveredFacts,
      git: { ...git, observed: { ...git.observed, parents: [otherCommit] } },
    },
  ]) {
    recoverPort.jvmCardProof.mockReturnValueOnce(observation);
    expect(await recoverInterruptedCommit(recover, recoverPort)).toEqual(
      reconciliationRequired,
    );
  }
  // and: the command's observation must also match the independently verified child
  expect(
    await recoverInterruptedCommit(
      {
        ...recover,
        observed: { ...recover.observed, commit: otherCommit },
      },
      recoverPort,
    ),
  ).toEqual(reconciliationRequired);
  // then: these ambiguous observations never request a write
  expect(recoverPort.apply).not.toHaveBeenCalled();
});

it("holds recovery when live evidence coherently substitutes another JVM generation", async () => {
  // given: the same receipts, review and child agree with a newly substituted build seal
  const { recover, recoverPort, recoveredFacts } = jvmCommitFixture();
  const { git, reviewedSubject, checks } = recoveredFacts;
  const jvmBuild = {
    ...git.build,
    sourceId: "replacement-candidate",
    generation: git.build.generation + 1,
  };
  recoverPort.jvmCardProof.mockReturnValueOnce({
    ...recoveredFacts,
    git: { ...git, build: jvmBuild },
    reviewedSubject: { ...reviewedSubject, jvmBuild },
    checks: checks.map((check) => ({ ...check, jvmBuild })),
  });

  // when: the new source seal is compared with the one recorded during preparation
  expect(await recoverInterruptedCommit(recover, recoverPort)).toEqual(
    reconciliationRequired,
  );
  // then: a self-consistent substitution still cannot record the commit
  expect(recoverPort.jvmCardProof).toHaveBeenCalledOnce();
  expect(recoverPort.apply).not.toHaveBeenCalled();
});

it("holds recovery when a durable JVM commit lacks the seal from preparation", async () => {
  // given: the legacy proof has the exact intent and receipts but no durable JVM seal
  const { recover, recoverPort, proof } = jvmCommitFixture();
  recoverPort.pendingCommit.mockReturnValueOnce(proof);

  // when: reconciling the exact clean child
  expect(await recoverInterruptedCommit(recover, recoverPort)).toEqual(
    reconciliationRequired,
  );
  // then: a fresh observation cannot fill in missing durable evidence
  expect(recoverPort.jvmCardProof).not.toHaveBeenCalled();
  expect(recoverPort.apply).not.toHaveBeenCalled();
});
