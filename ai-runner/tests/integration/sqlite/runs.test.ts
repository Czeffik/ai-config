import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { approvedRun, temporaryHome } from "./fixtures.js";

import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { fixture } from "../../unit/delivery/fixtures.js";
import { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";

it("fences an old supervisor and keeps the original run on repeated registration", () => {
  // given: an initial run and a supervisor explicitly replaced by another process
  const root = mkdtempSync(join(tmpdir(), "runner-ledger-"));
  const { state } = fixture();
  const initial = { ...state, revision: 0, history: [], questions: [] };
  try {
    using first = openSqliteRunner(join(root, "runner"));
    using second = openSqliteRunner(join(root, "runner"));
    expect(first.registerRun(initial)).toBe("recorded");
    const old = first.claimSupervisor(initial.runId, null)!;
    const live = second.claimSupervisor(initial.runId, old)!;
    // when: both try to register an authenticated owner proof and start again
    expect(
      first
        .run(old)
        .recordAuthority({ actor: initial.owner, proofId: "stale" }),
    ).toBe("conflict");
    expect(
      second
        .run(live)
        .recordAuthority({ actor: initial.owner, proofId: "owner" }),
    ).toBe("recorded");
    // then: registration cannot reset the original record or its ownership
    expect(first.registerRun({ ...initial, owner: "other" })).toBe("conflict");
    expect(first.claimSupervisor(initial.runId, old)).toBeNull();
    expect(second.readRun(initial.runId)).toMatchObject({
      state: initial,
      sessionsStarted: 0,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("binds private planning usage to its exact source and imports it after acceptance", async () => {
  // given: an approved plan and a runner ledger already closed at a verified revision
  using temp = temporaryHome();
  using store = openSqliteRunner(temp.home);
  const { owner, f } = await approvedRun(store);
  using seed = openStorage(temp.home);
  expect(
    seed.write((tx) =>
      tx.put("run", [owner.runId], {
        ...store.readRun(owner.runId),
        phase: "accepted",
        sessionsStarted: 1,
        spentUsd: "3",
      }),
    ),
  ).toBe("recorded");
  const binding = {
    runId: owner.runId,
    planRef: owner.planRef,
    planningRevision: "1",
    sessionId: "planning-session",
    attemptId: "planning",
    role: "planning" as const,
    sourceId: "private-trace",
    sourceDigest: `sha256:${"a".repeat(64)}`,
  };
  const observation = {
    version: 1 as const,
    runId: owner.runId,
    planRef: owner.planRef,
    planningRevision: "1",
    sessionId: binding.sessionId,
    attemptId: binding.attemptId,
    role: binding.role,
    sourceId: binding.sourceId,
    segmentId: "segment",
    windowStart: "2026-01-01T00:00:00Z",
    windowEnd: "2026-01-01T00:01:00Z",
    observedAt: "2026-01-02T00:00:00Z",
    amountUsd: "2",
  };
  const accepted = store.readRun(owner.runId);
  // when: records arrive from an unbound source and then the owner-bound source twice
  expect(store.externalUsage.ingest(observation, binding.sourceDigest)).toBe(
    "conflict",
  );
  expect(store.externalUsage.authorize(binding, f.authority)).toBe("recorded");
  expect(
    store.externalUsage.ingest(observation, `sha256:${"b".repeat(64)}`),
  ).toBe("conflict");
  expect(store.externalUsage.ingest(observation, binding.sourceDigest)).toBe(
    "recorded",
  );
  expect(store.externalUsage.ingest(observation, binding.sourceDigest)).toBe(
    "recorded",
  );
  expect(
    store.externalUsage.ingest(
      { ...observation, amountUsd: "5" },
      binding.sourceDigest,
    ),
  ).toBe("conflict");
  // then: only the trusted segment is available for reporting and the accepted ledger is unchanged
  expect(store.externalUsage.observations(owner.runId)).toEqual([
    { observation, sourceDigest: binding.sourceDigest },
  ]);
  expect(store.readRun(owner.runId)).toEqual(accepted);
});
