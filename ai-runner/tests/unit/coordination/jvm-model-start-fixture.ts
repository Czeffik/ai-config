import { vi } from "vitest";
import type {
  EffectIntent,
  EffectReservation,
} from "../../../src/domain/coordination/effects.js";
import {
  same,
  type ModelAssignment,
} from "../../../src/domain/coordination/identity.js";
import type { OrdinaryModelStartLookup } from "../../../src/domain/coordination/model-start.js";
import { decideRoleLaunch } from "../../../src/domain/coordination/roles.js";
import {
  reserveStart,
  type ReservationPort,
} from "../../../src/domain/delivery/reservation.js";
import { fixture, readyStep, scheduling } from "../delivery/fixtures.js";
import { jvmOrdinaryChecks } from "./jvm-ordinary-check-fixture.js";

export async function ordinaryModelStartFixture(
  profileVersion: 1 | 2 = 1,
  role: "implementer" | "correction" = "implementer",
) {
  const request = fixture();
  const state =
    profileVersion === 1 ? request.state : jvmOrdinaryChecks().run().state;
  const { profile, ref: planRef } = state.history.at(-1)!;
  const owner = { runId: state.runId, repository: state.repository, planRef };
  const worktree = {
    ...owner,
    id: "worker-view",
    claimId: "worker-claim",
    attemptId: request.attemptId,
    generation: request.stepGeneration,
    path: "/fixture/workers/view",
    ref: "refs/heads/codex/work-view",
    head: state.head,
    access: "write" as const,
  };
  const assignment: ModelAssignment = {
    ...owner,
    id: "assignment",
    attemptId: request.attemptId,
    generation: request.stepGeneration,
    role,
    scope: { kind: "card", cardId: request.cardId },
    actor: "worker",
    sessionId: "worker-session",
    profileId: profile.id,
    requested: profile.roles.implementer,
    worktree,
    files: ["src/**"],
    input: state.head,
    reviewId: null,
    toolPolicy: "restricted-v1",
  };
  let reservation: EffectReservation = {
    id: "model-effect",
    expectedVersion: 4,
    owner,
    target: { kind: "model", assignment },
  };
  if (profileVersion === 1) {
    // Exercise the real legacy role reservation before claiming its effect slot.
    const apply = vi.fn<ReservationPort["apply"]>(async () => ({
      kind: "recorded",
    }));
    const reserved = await reserveStart(request, {
      step: readyStep(),
      schedule: () => scheduling(),
      activeEffects: () => [],
      apply,
    });
    if (reserved.kind !== "reserved") throw Error("No worker reservation");
    const approval = apply.mock.calls[0]![0];
    const launch = decideRoleLaunch(
      {
        assignment,
        reservationId: reservation.id,
        expectedVersion: reservation.expectedVersion,
        observedHead: state.head,
        environment: {
          assignmentId: assignment.id,
          worktree,
          settings: assignment.requested,
          input: assignment.input,
          mode: "isolated",
          gitWrite: false,
          stateWrite: false,
          restricted: true,
        },
      },
      {
        assignment,
        approval: { kind: "delivery", intent: approval },
        registered: worktree,
        stateVersion: reservation.expectedVersion,
        effectSlot: null,
        approvalProofId: approval.approvalProofId,
        planReviewId: approval.planReviewId,
      },
    );
    if (launch.kind !== "eligible") throw Error("No model reservation");
    reservation = launch.reservation;
  }
  const authority = {
    owner,
    reservationId: reservation.id,
    executor: "executor",
    leaseId: "lease",
    until: 20,
  };
  const version = reservation.expectedVersion + 1;
  const slot = { reservation, state: "reserved" as const };
  const facts = { version, reservation, state: slot.state, slot, authority };
  const command = {
    kind: "start" as const,
    expectedVersion: version,
    reservation,
    observation: null,
    authority,
    now: 10,
  };
  const classification = {
    owner,
    profile: { id: profile.id, version: profile.version },
    version,
    slot,
  };
  let current = structuredClone(classification);
  const source = {
    currentOrdinaryModelStart: vi.fn<
      OrdinaryModelStartLookup["currentOrdinaryModelStart"]
    >(() => structuredClone(current)),
  };
  const writes: EffectIntent[] = [];
  let held: EffectIntent["expected"] = structuredClone(facts);
  const port = {
    apply: vi.fn(async (intent: EffectIntent) => {
      if (!same(held, intent.expected)) return "conflict" as const;
      held = {
        ...held,
        state: intent.next,
        slot: { ...slot, state: intent.next },
        version: held.version + 1,
      };
      writes.push(intent);
      return "recorded" as const;
    }),
  };
  const classifiedPort = {
    applyClassifiedStart: vi.fn(
      async (intent: EffectIntent, verified: typeof classification) => {
        if (!same(current, verified)) return "conflict" as const;
        return port.apply(intent);
      },
    ),
  };
  return {
    assignment,
    command,
    facts,
    classification,
    source,
    port: { ...port, ...classifiedPort },
    writes,
    classify: (next: typeof classification) => {
      current = next;
    },
  };
}
