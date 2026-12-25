import { expect, it, vi } from "vitest";
import {
  decideEffect,
  recordEffect,
  type EffectIntent,
} from "../../../src/domain/coordination/effects.js";

const owner = { runId: "run", planRef: "plan", repository: "/repo" };
const worktree = {
  ...owner,
  id: "view",
  claimId: "claim",
  generation: 1,
  attemptId: "attempt",
  path: "/workers/view",
  ref: "refs/heads/codex/view",
  head: "a".repeat(40),
  access: "write" as const,
};
const gitCommonDirectory = "/repo/.git";
const target = {
  kind: "remove-worktree" as const,
  worktree,
  gitCommonDirectory,
};
const reservation = { id: "effect", expectedVersion: 5, owner, target };
const authority = {
  owner,
  reservationId: "effect",
  executor: "supervisor",
  leaseId: "supervisor-lease",
  until: 20,
};
const ready = {
  version: 6,
  reservation,
  state: "reserved" as const,
  slot: { reservation, state: "reserved" as const },
  authority,
  custody: {
    path: { worktree, gitCommonDirectory, state: "linked" as const },
    ref: { worktree, gitCommonDirectory, state: "linked" as const },
  },
};
const start = {
  authority,
  now: 10,
  kind: "start" as const,
  expectedVersion: 6,
  reservation,
  observation: null,
};

it("grants a single start only for the exact durable reservation and winning compare-and-set", async () => {
  // given: a pending irreversible effect and an atomic port racing another worker
  const port = {
    apply: vi
      .fn<(intent: EffectIntent) => Promise<"recorded" | "conflict">>()
      .mockResolvedValueOnce("recorded")
      .mockResolvedValue("conflict"),
  };
  // when: starting twice from one snapshot
  expect(await recordEffect(start, ready, port)).toMatchObject({
    kind: "started",
  });
  expect(await recordEffect(start, ready, port)).toMatchObject({
    kind: "rejected",
    reason: "state-conflict",
  });
  // and: an expired or substituted authority never grants an effect
  expect(decideEffect({ ...start, now: 20 }, ready)).toMatchObject({
    kind: "rejected",
    reason: "authority-unverified",
  });
  expect(
    decideEffect(
      { ...start, authority: { ...authority, leaseId: "other" } },
      ready,
    ),
  ).toMatchObject({ kind: "rejected", reason: "authority-unverified" });
  expect(
    decideEffect(start, { ...ready, custody: { ...ready.custody, ref: null } }),
  ).toMatchObject({ kind: "rejected", reason: "worktree-custody-unverified" });
  // and: stale or foreign reservations and a restarted consumer cannot start again
  expect(
    decideEffect(
      {
        ...start,
        reservation: {
          ...reservation,
          target: { ...target, worktree: { ...worktree, generation: 2 } },
        },
      },
      ready,
    ),
  ).toMatchObject({ kind: "rejected" });
  expect(
    decideEffect(start, {
      ...ready,
      state: "executing",
      slot: { reservation, state: "executing" },
    }),
  ).toMatchObject({
    kind: "paused",
  });
});

it("requires an exact independent observation to recover uncertain effects without granting a retry", () => {
  // given: a lost owner with a possibly running effect
  const command = {
    kind: "recover" as const,
    expectedVersion: 6,
    reservation,
    observation: {
      id: "inspection",
      reservationId: "effect",
      owner,
      target,
      status: "unknown" as const,
    },
  };
  const facts = {
    ...ready,
    state: "executing" as const,
    slot: { reservation, state: "executing" as const },
  };
  const inspect = (
    observation:
      | typeof command.observation
      | NonNullable<Parameters<typeof decideEffect>[0]["observation"]>,
  ) => decideEffect({ ...command, observation }, { ...facts, observation });
  // when: reconciling absent, observed and contradictory effects
  expect(decideEffect(command, facts)).toMatchObject({
    kind: "eligible",
    intent: { next: "uncertain", disposition: "pause" },
  });
  expect(inspect({ ...command.observation, status: "absent" })).toMatchObject({
    kind: "eligible",
    intent: { next: "verified-absent", disposition: "preserve" },
  });
  expect(
    inspect({
      ...command.observation,
      status: "observed",
      result: { kind: "worktree-removed", worktree },
    }),
  ).toMatchObject({
    kind: "eligible",
    intent: { next: "observed", disposition: "recover" },
  });
  expect(
    inspect({
      ...command.observation,
      status: "observed",
      result: {
        kind: "worktree-removed",
        worktree: { ...worktree, id: "foreign" },
      },
    }),
  ).toMatchObject({
    kind: "eligible",
    intent: { next: "uncertain", disposition: "pause" },
  });
  // then: even verified absence cannot reuse the reservation
  expect(
    decideEffect(start, {
      ...ready,
      state: "verified-absent",
      slot: { reservation, state: "verified-absent" },
    }),
  ).toMatchObject({ kind: "rejected" });
});

it("settles exact absence before start with a compare-and-set shared by both contenders", async () => {
  const observation = {
    id: "no-start-inspection",
    reservationId: reservation.id,
    owner,
    target,
    status: "absent" as const,
  };
  const command = {
    kind: "settle-unstarted" as const,
    expectedVersion: ready.version,
    reservation,
    observation,
    authority,
    now: 10,
  };
  const facts = { ...ready, observation };
  for (const [commandObservation, independentObservation] of [
    [observation, null],
    [null, observation],
    [
      { ...observation, status: "unknown" as const },
      { ...observation, status: "unknown" as const },
    ],
    [
      { ...observation, reservationId: "foreign-effect" },
      { ...observation, reservationId: "foreign-effect" },
    ],
    [
      { ...observation, owner: { ...owner, runId: "foreign-run" } },
      { ...observation, owner: { ...owner, runId: "foreign-run" } },
    ],
  ] as const)
    expect(
      decideEffect(
        { ...command, observation: commandObservation },
        { ...facts, observation: independentObservation },
      ),
    ).toMatchObject({ kind: "rejected" });
  expect(
    decideEffect(
      { ...command, authority: { ...authority, leaseId: "old-lease" } },
      facts,
    ),
  ).toMatchObject({ kind: "rejected", reason: "authority-unverified" });
  expect(
    decideEffect({ ...command, now: authority.until }, facts),
  ).toMatchObject({ kind: "rejected" });
  for (const state of [
    "executing",
    "uncertain",
    "observed",
    "verified-absent",
  ] as const)
    expect(
      decideEffect(command, { ...facts, state, slot: { reservation, state } }),
    ).toMatchObject({ kind: "rejected" });
  expect(
    decideEffect({ ...command, expectedVersion: ready.version + 1 }, facts),
  ).toMatchObject({ kind: "rejected", reason: "stale-reservation" });

  for (const order of [
    [command, start],
    [start, command],
  ] as const) {
    let persisted = {
      version: facts.version,
      state: facts.state as EffectIntent["next"],
    };
    const apply = vi.fn(async (intent: EffectIntent) => {
      if (
        intent.expected.version !== persisted.version ||
        intent.expected.state !== persisted.state
      )
        return "conflict" as const;
      persisted = { version: persisted.version + 1, state: intent.next };
      return "recorded" as const;
    });
    const [winner, loser] = await Promise.all(
      order.map((entry) => recordEffect(entry, facts, { apply })),
    );
    expect(apply).toHaveBeenCalledTimes(2);
    expect(loser).toMatchObject({ kind: "rejected", reason: "state-conflict" });
    if (order[0].kind === "settle-unstarted") {
      expect(winner).toMatchObject({
        kind: "reconciled",
        state: "verified-absent",
        disposition: "preserve",
      });
      expect(apply).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ observation, next: "verified-absent" }),
      );
      expect(
        decideEffect(
          { ...start, expectedVersion: persisted.version },
          {
            ...facts,
            ...persisted,
            slot: { reservation, state: persisted.state },
          },
        ),
      ).toMatchObject({ kind: "rejected", reason: "effect-already-settled" });
    } else {
      expect(winner).toMatchObject({ kind: "started", state: "executing" });
    }
  }
});
