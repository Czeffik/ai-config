import { expect, it, vi } from "vitest";
import {
  finishStage,
  type FinishPort,
} from "../../../src/domain/delivery/finish.js";
import { approvedJvmPlan } from "../../fixtures/jvm-approval.js";

function finishFixture() {
  const { command, context, currentApproval, authority } = approvedJvmPlan();
  const { head: _baseline, repository: _repository, ...plan } = command;
  const observedHead = "b".repeat(40);
  const observedTree = "c".repeat(40);
  const observedRef = command.state.history.at(-1)!.profile.target.branch;
  const runId = command.state.runId;
  const verification = {
    id: "current-verification",
    runId,
    planRef: command.planRef,
    head: observedHead,
    candidate: observedTree,
  };
  const acceptance = {
    version: 1 as const,
    kind: "acceptance" as const,
    id: "owner-acceptance",
    operator: command.operator,
    planRef: command.planRef,
    head: observedHead,
    verificationReceiptId: verification.id,
  };
  const ready = {
    ...plan,
    authority,
    expectedVersion: context.expectedStateVersion,
    observedHead,
    observedTree,
    observedRef,
    phase: "verified" as const,
    clean: true,
    action: "ready" as const,
    acceptance: null,
    verification,
    eventId: "mark-ready",
  };
  const accept = {
    ...ready,
    action: "accept" as const,
    phase: "ready" as const,
    acceptance,
    eventId: "record-acceptance",
  };
  const observation = {
    runId,
    version: ready.expectedVersion,
    authority,
    observedHead,
    observedTree,
    observedRef,
    clean: true,
    phase: ready.phase,
  };
  const acceptanceProof = {
    runId,
    version: accept.expectedVersion,
    authority,
    attestation: acceptance,
  };
  const port = {
    apply: vi.fn<FinishPort["apply"]>(async () => ({ kind: "recorded" })),
    verification: vi.fn(() => verification),
    readCurrentApproval: vi.fn(context.readCurrentApproval),
    observeJvmFinish: vi.fn(
      ():
        | (Omit<typeof observation, "phase"> & { phase: "verified" | "ready" })
        | null => observation,
    ),
    authenticatedAcceptance: vi.fn((): typeof acceptanceProof | null => null),
  };
  return { port, ready, accept, observation, acceptanceProof, currentApproval };
}

it("binds JVM readiness to independently observed approval, verification and clean Git", async () => {
  // given a current approved plan, durable verification and live clean checkout
  const { ready, port, observation } = finishFixture();
  // when marking the exact verified commit ready
  const result = await finishStage(ready, port);
  // then the guard receives the verified state and Git observation
  expect(result.kind).toBe("ready");
  expect(port.apply).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      expectedVersion: ready.expectedVersion,
      state: ready.state,
      jvm: { observation, acceptance: null },
    }),
  );
});

it("rejects JVM handoff when approval, verified receipt or the observed run and checkout move", async () => {
  // given a current ready request with a claimed clean checkout
  const { ready, port, observation, currentApproval } = finishFixture();
  // when the trusted view is absent, advanced or points at a different checkout
  for (const observed of [
    null,
    { ...observation, version: observation.version + 1 },
    { ...observation, phase: "ready" as const },
    { ...observation, observedHead: "e".repeat(40) },
    { ...observation, observedTree: "e".repeat(40) },
    { ...observation, observedRef: "other-task" },
    { ...observation, clean: false },
    {
      ...observation,
      authority: { ...observation.authority, proofId: "another-proof" },
    },
  ]) {
    port.observeJvmFinish.mockReturnValue(observed);
    expect((await finishStage(ready, port)).kind).toBe("rejected");
  }
  port.observeJvmFinish.mockReturnValue(observation);
  expect(
    (await finishStage(ready, { ...port, verification: () => null })).kind,
  ).toBe("rejected");
  port.readCurrentApproval.mockReturnValue({
    ...currentApproval,
    facts: {
      ...currentApproval.facts,
      review: {
        ...currentApproval.facts.review,
        stateVersion: ready.expectedVersion + 1,
      },
    },
  });
  expect((await finishStage(ready, port)).kind).toBe("rejected");
  const { readCurrentApproval: _read, ...unqualified } = port;
  expect((await finishStage(ready, unqualified)).kind).toBe("rejected");
  // then no guarded write is requested
  expect(port.apply).not.toHaveBeenCalled();
});

it("requires a separate authenticated owner decision for the exact ready JVM proof", async () => {
  // given an automatic caller can construct an attestation from visible data
  const { accept, port, observation, acceptanceProof } = finishFixture();
  port.observeJvmFinish.mockReturnValue({ ...observation, phase: "ready" });
  // when the current decision is missing, for another owner, receipt, proof or version
  for (const proof of [
    null,
    { ...acceptanceProof, version: accept.expectedVersion - 1 },
    {
      ...acceptanceProof,
      authority: { ...accept.authority, proofId: "other-session" },
    },
    {
      ...acceptanceProof,
      attestation: { ...accept.acceptance, verificationReceiptId: "old-ready" },
    },
  ]) {
    port.authenticatedAcceptance.mockReturnValue(proof);
    expect((await finishStage(accept, port)).kind).toBe("rejected");
  }
  port.authenticatedAcceptance.mockReturnValue(acceptanceProof);
  expect(
    (
      await finishStage(
        {
          ...accept,
          operator: "automated",
          authority: { ...accept.authority, actor: "automated" },
        },
        port,
      )
    ).kind,
  ).toBe("rejected");
  expect(port.apply).not.toHaveBeenCalled();
  // then only the authenticated decision may reach the writer
  expect((await finishStage(accept, port)).kind).toBe("accepted");
  expect(port.apply).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      jvm: {
        observation: { ...observation, phase: "ready" },
        acceptance: acceptanceProof,
      },
    }),
  );
});

it("reports a guarded conflict when the run advances just before recording readiness", async () => {
  // given the proof and Git observation initially agree at one version
  const { ready, port, observation } = finishFixture();
  let version = observation.version;
  const recorded: string[] = [];
  port.apply.mockImplementationOnce(async (intent) => {
    version += 1;
    if (intent.expectedVersion !== version) return { kind: "conflict" };
    recorded.push(intent.eventId);
    return { kind: "recorded" };
  });
  // when the guarded writer observes a later version
  const result = await finishStage(ready, port);
  // then the current run is preserved and the event is not published
  expect(result).toEqual({ kind: "rejected", reason: "state-conflict" });
  expect(recorded).toEqual([]);
  expect(port.apply).toHaveBeenCalledTimes(1);
});
