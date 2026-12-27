import { describe, expect, it, vi } from "vitest";
import { reserveAuthorized } from "../../../src/domain/delivery/authorization.js";
import { registerClaim } from "../../../src/domain/delivery/claim.js";
import type { JvmCardProofQuery } from "../../../src/domain/delivery/links.js";
import {
  jvmClaimFixture,
  jvmClaimHistoryFixture,
} from "./jvm-claim-fixture.js";

const invalidState = { kind: "rejected", reason: "invalid-state" };
const staleReservation = { kind: "rejected", reason: "stale-reservation" };
const stateConflict = { kind: "rejected", reason: "state-conflict" };
const movedHead = "f".repeat(40);

describe("JVM worker reservation and claim", () => {
  it("joins current approval, verified task HEAD and a pending worker at successive versions", async () => {
    // given: the plan remains approved after reservation advances the run
    const f = jvmClaimFixture();
    const { request, registration, reservePort, claimPort } = f;
    const original = structuredClone(request.state);

    // when: reserving the eligible card, then registering its current pending claim
    const reserved = await reserveAuthorized(request, reservePort);
    const registered = await registerClaim(registration, claimPort);

    // then: both guarded writes receive the complete verified state and current proof
    expect(reserved).toEqual({
      kind: "reserved",
      planRef: request.planRef,
      attemptId: request.attemptId,
      evidenceIds: [],
    });
    expect(registered).toEqual({
      kind: "registered",
      planRef: registration.planRef,
      claimId: registration.claimId,
      generation: registration.generation,
      attemptId: request.attemptId,
    });
    for (const [port, expectedVersion] of [
      [reservePort, request.expectedVersion],
      [claimPort, registration.expectedVersion],
    ] as const) {
      expect(port.readCurrentApproval).toHaveBeenCalledExactlyOnceWith(
        request.state.runId,
      );
      expect(port.jvmTaskHead).toHaveBeenCalledExactlyOnceWith(
        request.state.runId,
        request.planRef,
      );
      expect(port.apply).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          state: original,
          expectedVersion,
          authority: f.approval.authority,
          planReviewId: f.approval.receipt.id,
          approvalProofId: f.active.approval?.proofId,
          observedHead: request.observedHead,
        }),
      );
      expect(Object.isFrozen(port.apply.mock.calls[0]![0].state)).toBe(true);
    }
    expect(
      claimPort.currentJvmWorkerReservation,
    ).toHaveBeenCalledExactlyOnceWith(
      request.state.runId,
      request.planRef,
      request.cardId,
    );
    expect(claimPort.workerReservation).not.toHaveBeenCalled();
    expect(claimPort.apply.mock.calls[0]![0].reservation).toEqual(
      f.reservation,
    );
    expect(request.state).toEqual(original);
    expect(Object.isFrozen(reserved)).toBe(true);
    expect(Object.isFrozen(registered)).toBe(true);
  });

  it("refuses both effects without a qualified reader or when the approval belongs to a different snapshot", async () => {
    // given: otherwise eligible reservation and claim commands
    const {
      request,
      registration,
      reservePort,
      claimPort,
      approval,
      claimApproval,
    } = jvmClaimFixture();
    const { readCurrentApproval: _reserve, ...legacyReserve } = reservePort;
    const { readCurrentApproval: _claim, ...legacyClaim } = claimPort;

    // then: production-style ports cannot use a caller-supplied lookup
    expect(await reserveAuthorized(request, legacyReserve)).toEqual(
      invalidState,
    );
    expect(await registerClaim(registration, legacyClaim)).toEqual(
      invalidState,
    );
    expect(
      await reserveAuthorized(
        { ...request, readCurrentApproval: reservePort.readCurrentApproval },
        legacyReserve,
      ),
    ).toEqual({ kind: "rejected", reason: "invalid-command" });
    expect(
      await registerClaim(
        { ...registration, readCurrentApproval: claimPort.readCurrentApproval },
        legacyClaim,
      ),
    ).toEqual({ kind: "rejected", reason: "invalid-command" });

    // and: a newer lookup or a changed complete state cannot authorize the earlier decision
    const changed = {
      ...claimApproval,
      state: { ...claimApproval.state, head: movedHead },
    };
    reservePort.readCurrentApproval.mockReturnValueOnce(claimApproval);
    claimPort.readCurrentApproval.mockReturnValueOnce(changed);
    expect(await reserveAuthorized(request, reservePort)).toEqual(invalidState);
    expect(await registerClaim(registration, claimPort)).toEqual(invalidState);
    claimPort.readCurrentApproval.mockReturnValueOnce({
      ...claimApproval,
      facts: {
        ...claimApproval.facts,
        authority: {
          ...approval.currentApproval.facts.authority,
          operator: "different-owner",
        },
      },
    });
    expect(await registerClaim(registration, claimPort)).toEqual(invalidState);
    expect(reservePort.step).not.toHaveBeenCalled();
    expect(reservePort.apply).not.toHaveBeenCalled();
    expect(claimPort.apply).not.toHaveBeenCalled();
  });

  it("rejects a missing, moved, dirty or differently identified task checkout", async () => {
    // given: current trusted approval for each effect
    const { request, registration, reservePort, claimPort, task, claimTask } =
      jvmClaimFixture();
    const { jvmTaskHead: _reserve, ...noReserveHead } = reservePort;
    const { jvmTaskHead: _claim, ...noClaimHead } = claimPort;
    expect(await reserveAuthorized(request, noReserveHead)).toEqual(
      invalidState,
    );
    expect(await registerClaim(registration, noClaimHead)).toEqual(
      invalidState,
    );

    // when: checking independent Git observations
    for (const differences of [
      { head: movedHead },
      { clean: false },
      { runId: "another-run" },
      { planRef: "another-plan" },
      { repository: "/fixture/another-repo" },
      { ref: "another-branch" },
      { version: task.version - 1 },
    ]) {
      // then: each mismatch stops the writer
      expect(
        await reserveAuthorized(request, {
          ...reservePort,
          jvmTaskHead: () => ({ ...task, ...differences }),
        }),
      ).toEqual(invalidState);
      expect(
        await registerClaim(registration, {
          ...claimPort,
          jvmTaskHead: () => ({ ...claimTask, ...differences }),
        }),
      ).toEqual(invalidState);
    }
    expect(reservePort.apply).not.toHaveBeenCalled();
    expect(claimPort.apply).not.toHaveBeenCalled();
  });

  it("refuses historical or mismatched pending claims even if the lookup by attempt would succeed", async () => {
    // given: a stale reservation row is still readable by attempt
    const { registration, claimPort, reservation } = jvmClaimFixture();
    const { currentJvmWorkerReservation: _current, ...byAttempt } = claimPort;
    expect(await registerClaim(registration, byAttempt)).toEqual(
      staleReservation,
    );

    // when: the current slot cannot attest the requested pending claim
    for (const differences of [
      { generation: reservation.generation + 1 },
      { attemptId: "new-attempt" },
      { claimId: "different-claim" },
      { path: "/workers/different" },
      { head: movedHead },
      { status: "registered" },
    ]) {
      claimPort.currentJvmWorkerReservation.mockReturnValueOnce({
        version: registration.expectedVersion,
        reservation: { ...reservation, ...differences },
      });
      expect(await registerClaim(registration, claimPort)).toEqual(
        staleReservation,
      );
    }
    claimPort.currentJvmWorkerReservation.mockReturnValueOnce({
      version: registration.expectedVersion - 1,
      reservation,
    });
    expect(await registerClaim(registration, claimPort)).toEqual(
      staleReservation,
    );
    expect(claimPort.workerReservation).not.toHaveBeenCalled();
    expect(claimPort.apply).not.toHaveBeenCalled();
  });

  it("requires a verified historical direct child before reserving or registering its dependent card", async () => {
    // given: the clean task checkout sits at the completed card's commit
    const f = jvmClaimHistoryFixture();
    const {
      request,
      registration,
      reservePort,
      claimPort,
      integration,
      proof,
    } = f;
    const jvmCardProof = vi.fn((query: JvmCardProofQuery) =>
      query.kind === "historical" ? proof : null,
    );
    const reserve = { ...reservePort, integration, jvmCardProof };
    const claim = { ...claimPort, integration, jvmCardProof };

    // when: both effects join the current proof of the predecessor
    expect((await reserveAuthorized(request, reserve)).kind).toBe("reserved");
    expect((await registerClaim(registration, claim)).kind).toBe("registered");
    expect(jvmCardProof).toHaveBeenCalledTimes(2);
    expect(jvmCardProof).toHaveBeenCalledWith({
      kind: "historical",
      runId: request.state.runId,
      planRef: request.planRef,
      cardId: request.links[0]!.cardId,
      integrationId: request.links[0]!.id,
    });

    // then: a missing proof or substituted parent prevents further writes
    const wrongParent = { ...proof.git.observed, parents: [movedHead] };
    for (const observed of [
      null,
      { ...proof, git: { ...proof.git, observed: wrongParent } },
    ]) {
      jvmCardProof.mockReturnValue(observed);
      expect(await reserveAuthorized(request, reserve)).toEqual(invalidState);
      expect(await registerClaim(registration, claim)).toEqual(invalidState);
    }
    expect(reservePort.apply).toHaveBeenCalledOnce();
    expect(claimPort.apply).toHaveBeenCalledOnce();
  });

  it("retains bounded scheduling and rejects state movement at the guarded writer", async () => {
    // given: correctly verified facts and one eligible, affordable attempt
    const { request, registration, reservePort, claimPort, active } =
      jvmClaimFixture();
    expect(
      await reserveAuthorized({ ...request, spentUsd: null }, reservePort),
    ).toEqual({ kind: "paused", reason: "budget-unknown" });
    expect(
      await reserveAuthorized(
        { ...request, spentUsd: active.profile.limits.budgetUsd },
        reservePort,
      ),
    ).toEqual({ kind: "paused", reason: "budget-exhausted" });
    expect(
      await reserveAuthorized(
        { ...request, started: active.profile.limits.sessions },
        reservePort,
      ),
    ).toEqual(invalidState);
    expect(
      await reserveAuthorized({ ...request, stepGeneration: 2 }, reservePort),
    ).toEqual({ kind: "rejected", reason: "stale-step" });
    expect(reservePort.apply).not.toHaveBeenCalled();
    expect(claimPort.apply).not.toHaveBeenCalled();

    // when: two callers reach each guarded writer using the same snapshot
    let currentVersion = request.expectedVersion;
    const compareAndRecord = async ({
      expectedVersion,
    }: {
      expectedVersion: number;
    }) => {
      if (expectedVersion !== currentVersion)
        return { kind: "conflict" as const };
      currentVersion += 1;
      return { kind: "recorded" as const };
    };
    reservePort.apply.mockImplementation(compareAndRecord);
    claimPort.apply.mockImplementation(compareAndRecord);
    const reservations = await Promise.all([
      reserveAuthorized(request, reservePort),
      reserveAuthorized(request, reservePort),
    ]);
    const claims = await Promise.all([
      registerClaim(registration, claimPort),
      registerClaim(registration, claimPort),
    ]);

    // then: only the writer's first commit at each version grants authority
    expect(reservations).toEqual([
      expect.objectContaining({ kind: "reserved" }),
      stateConflict,
    ]);
    expect(claims).toEqual([
      expect.objectContaining({ kind: "registered" }),
      stateConflict,
    ]);
    expect(reservePort.apply).toHaveBeenCalledTimes(2);
    expect(claimPort.apply).toHaveBeenCalledTimes(2);
  });
});
