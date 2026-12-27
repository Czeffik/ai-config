import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  approvedPrerequisite,
  taskWorkspace,
} from "../../fixtures/cli/task.js";
import { recordExecutionUsage } from "../../fixtures/cli/record-execution-usage.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { sqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import {
  inventory,
  recordRuntimeStop,
  type RuntimeStop,
} from "../../../src/infrastructure/config/composition-role-runtime.js";
import { recordThreadBinding } from "../../../src/infrastructure/config/usage-thread.js";
import type { Context } from "../../../src/infrastructure/config/execution.js";
import type { UsageInventory } from "../../../src/infrastructure/sqlite/outbox.js";

it("estimates only a stopped attempt and exports the same private token evidence without inventing a charge", async () => {
  // given an exact closed inventory with a verified thread and stop spanning UTC midnight
  using fixture = taskWorkspace();
  const planRef = await approvedPrerequisite(fixture);
  const { cli } = fixture;
  recordExecutionUsage(fixture, {
    runId: "task",
    planRef,
    assignmentId: "assignment",
    sessionId: "session",
    chargeUsd: null,
  });
  // then the report and export use the attempt's UTC start day and the actual charge stays unknown
  const report = cli(["report", "task", "--role", "implementer"]);
  expect(report.code, report.stderr).toBe(0);
  expect(report.data.detail).toMatchObject({
    totals: { input: 20, cachedInput: 0, output: 4, chargeUsd: null },
    apiEquivalent: { totalUsd: "0.00008", complete: true },
    segments: [
      {
        apiEquivalent: {
          modelBasis: "requested",
          rateSnapshot: { priceDate: "2026-12-27" },
        },
      },
    ],
  });
  const path = join(fixture.root, "report.json");
  const saved = cli([
    "export",
    "task",
    "--role",
    "implementer",
    "--to",
    path,
    "--authorize",
  ]);
  expect(saved.code, saved.stderr).toBe(0);
  const contents = readFileSync(path, "utf8");
  expect(JSON.parse(contents)).toEqual(report.data.detail);
  expect(contents).not.toContain("gpt-6.2-sol");
  expect(statSync(path).mode & 0o777).toBe(0o600);
});

it("isolates corrupt comparison evidence from usage and checkpoint reports", async () => {
  // given a valid inventory and a malformed rate in a private store
  using fixture = taskWorkspace();
  const planRef = await approvedPrerequisite(fixture);
  recordExecutionUsage(fixture, {
    runId: "task",
    planRef,
    assignmentId: "assignment",
    sessionId: "session",
    chargeUsd: "0.25",
  });
  using db = openStorage(fixture.store, "existing");
  expect(
    db.write((tx) =>
      tx.insert("api-equivalent-price", ["2026-12-27", "extra"], {
        private: "PRIVATE_TEST_MARKER",
      }),
    ),
  ).toBe("recorded");
  // when the raw catalog is rejected, trusted counters and actual charges remain available
  const report = fixture.cli(["report", "task", "--role", "implementer"]);
  expect(report.code, report.stderr).toBe(0);
  expect(report.stdout).not.toContain("PRIVATE_TEST_MARKER");
  expect(report.data.detail).toMatchObject({
    totals: { input: 20, output: 4, chargeUsd: "0.25" },
    apiEquivalent: { complete: false, totalUsd: null },
  });
  const prices = fixture.cli(["prices"]);
  expect(prices.code).toBe(1);
  expect(prices.stderr).not.toContain("PRIVATE_TEST_MARKER");
});

it.each([
  "no-stop",
  "missing",
  "unverified",
  "foreign",
  "mismatched-counts",
] as const)(
  "keeps token evidence unknown with a %s thread or receipt",
  async (thread) => {
    using fixture = taskWorkspace();
    const planRef = await approvedPrerequisite(fixture);
    recordExecutionUsage(fixture, {
      runId: "task",
      planRef,
      assignmentId: "assignment",
      sessionId: "session",
      chargeUsd: "0.25",
      thread,
    });
    const report = fixture.cli(["report", "task", "--role", "implementer"]);
    expect(report.code, report.stderr).toBe(0);
    expect(report.data.detail).toMatchObject({
      totals: {
        input: null,
        cachedInput: null,
        output: null,
        chargeUsd: "0.25",
      },
      apiEquivalent: { complete: false, totalUsd: null },
    });
  },
);

type ExecutionSeed = ReturnType<typeof recordExecutionUsage>;

function prepareRuntimeStop(
  store: ReturnType<typeof openStorage>,
  { reservation, binding, observation }: ExecutionSeed,
  bind = true,
) {
  const { id } = reservation;
  expect(
    store.write((tx) => {
      tx.delete("runtime-stop", [id]);
      tx.put("effect", [id], { reservation, state: "executing" });
      tx.insert("codex-artifacts", [id], observation.artifacts);
      if (bind) recordThreadBinding(tx, reservation, binding);
    }),
  ).toBe("recorded");
}

function captureContext(store: ReturnType<typeof openStorage>, runId: string) {
  const runner = sqliteRunner(store);
  const epoch = runner.claimSupervisor(runId, null);
  if (!epoch) throw new Error("Missing fixture supervisor");
  const run = () => {
    const current = runner.readRun(runId);
    if (!current) throw new Error("Missing fixture run");
    return current;
  };
  const price = vi.fn(async () => ({ source: "fixture", chargeUsd: "0.5" }));
  const c: Context = {
    store,
    epoch,
    run,
    ports: runner.run(epoch),
    operator: run().state.owner,
    ref: run().state.history.at(-1)!.ref,
    refreshTarget: false,
    targetPinAtStart: null,
    runtime: {
      version: "1",
      dockerExecutable: "/unused",
      dockerSocket: "/unused.sock",
      harness: { version: 1, probes: [] },
      verify: async () => false,
      verifyBoundary: async () => null,
      readScopedCredential: async () => null,
      observeArtifactExit: async () => null,
      pricing: price,
    },
    signal: new AbortController().signal,
    telemetry: {
      async observe(_boundary, _identity, operation) {
        return operation();
      },
    },
  };
  return { c, price };
}

function reportTokens(
  fixture: ReturnType<typeof taskWorkspace>,
  runId: string,
) {
  const report = fixture.cli(["report", runId, "--role", "implementer"]);
  expect(report.code, report.stderr).toBe(0);
  return report;
}

it.each(["before stop", "after stop"] as const)(
  "uses exact historical capture when index evidence is lost %s",
  async (timing) => {
    // given a previously bound thread and an executing attempt crossing UTC midnight
    using fixture = taskWorkspace();
    const ref = await approvedPrerequisite(fixture);
    const seed = recordExecutionUsage(fixture, {
      runId: "task",
      planRef: ref,
      assignmentId: "assignment",
      sessionId: "session",
      chargeUsd: null,
      thread: "missing",
    });
    const { reservation, observation, binding } = seed;
    using store = openStorage(fixture.store, "existing");
    const { c, price } = captureContext(store, "task");
    prepareRuntimeStop(store, seed);

    // when the trusted stop is recorded before or after losing the bindings
    if (timing === "after stop")
      await recordRuntimeStop(c, reservation, observation);
    expect(
      store.write((tx) => {
        if (timing === "after stop")
          tx.delete("codex-thread", ["task", reservation.id]);
        tx.delete("codex-thread-id", [binding.threadId]);
      }),
    ).toBe("recorded");
    if (timing === "before stop")
      await recordRuntimeStop(c, reservation, observation);

    // then only the witnessed stop retains the real counters, without a new quote
    const observed = timing === "after stop";
    const recovered = await inventory(c, reservation, observation);
    expect(recovered?.observations).toMatchObject(
      observed
        ? [{ input: 20, cachedInput: 0, output: 4, chargeUsd: null }]
        : [],
    );
    expect(price).not.toHaveBeenCalled();
    const report = reportTokens(fixture, "task");
    expect(report.data.detail).toMatchObject({
      totals: {
        input: observed ? 20 : null,
        output: observed ? 4 : null,
        chargeUsd: null,
      },
      apiEquivalent: {
        totalUsd: observed ? "0.00008" : null,
        complete: observed,
      },
    });

    // and exact live bindings may establish present ownership without a historical witness
    if (!observed) {
      expect(
        store.write((tx) => {
          tx.insert("codex-thread-id", [binding.threadId], reservation.id);
        }),
      ).toBe("recorded");
      expect(reportTokens(fixture, "task").data.detail).toMatchObject({
        totals: { input: 20, output: 4, chargeUsd: null },
        apiEquivalent: { totalUsd: "0.00008", complete: true },
      });
      expect(
        store.read((tx) =>
          tx.get<RuntimeStop>("runtime-stop", [reservation.id]),
        )?.usageCapture,
      ).toBeNull();
    }
  },
);

it("requires both live indexes to agree in one SQLite snapshot for recovery and pricing", async () => {
  // given an exact stopped attempt whose reverse index was absent at capture
  using fixture = taskWorkspace();
  const ref = await approvedPrerequisite(fixture);
  const seed = recordExecutionUsage(fixture, {
    runId: "task",
    planRef: ref,
    assignmentId: "assignment",
    sessionId: "session",
    chargeUsd: null,
    thread: "missing",
  });
  const { reservation, observation, binding } = seed;
  using store = openStorage(fixture.store, "existing");
  using writer = openStorage(fixture.store, "existing");
  const { c, price } = captureContext(store, "task");
  prepareRuntimeStop(store, seed);
  const forward = [binding.runId, reservation.id];
  const reverse = [binding.threadId];
  expect(writer.write((tx) => tx.delete("codex-thread-id", reverse))).toBe(
    "recorded",
  );
  await recordRuntimeStop(c, reservation, observation);

  // when a competing connection switches the matching index after the first row is read
  let switches = 0;
  const interleave =
    (read: typeof store.read): typeof store.read =>
    (operation) => {
      expect(
        writer.write((tx) => {
          tx.put("codex-thread", forward, binding);
          tx.put("codex-thread-id", reverse, "foreign-reservation");
        }),
      ).toBe("recorded");
      return read((tx) =>
        operation({
          ...tx,
          get<T>(collection: string, key: Parameters<typeof tx.get>[1]) {
            const value = tx.get<T>(collection, key);
            if (collection === "codex-thread") {
              expect(
                writer.write((write) => {
                  write.put("codex-thread", forward, {
                    ...binding,
                    assignmentId: "foreign-assignment",
                  });
                  write.put("codex-thread-id", reverse, reservation.id);
                }),
              ).toBe("recorded");
              switches++;
            }
            return value;
          },
        }),
      );
    };
  const racing = {
    ...c,
    store: {
      ...store,
      read: interleave(store.read),
      inspect: interleave(store.inspect),
    },
  };
  const recovered = await inventory(racing, reservation, observation);

  // then both decisions see an inconsistent pair and refuse its evidence
  expect(switches).toBe(2);
  expect.soft(recovered?.observations).toEqual([]);
  expect.soft(price).not.toHaveBeenCalled();
});

it("refuses a second claim on a globally owned thread, including with both mutable indexes", async () => {
  // given two approved runs and an exact original stop
  using fixture = taskWorkspace();
  const originalRef = await approvedPrerequisite(fixture);
  const foreignRef = await approvedPrerequisite(fixture, {
    runId: "foreign",
    receipt: "foreign-review",
  });
  using store = openStorage(fixture.store, "existing");
  const original = recordExecutionUsage(fixture, {
    runId: "task",
    planRef: originalRef,
    assignmentId: "assignment",
    sessionId: "session",
    chargeUsd: null,
    thread: "missing",
  });
  const first = captureContext(store, "task");
  prepareRuntimeStop(store, original);
  await recordRuntimeStop(first.c, original.reservation, original.observation);
  const originalStop = store.read((tx) =>
    tx.get<RuntimeStop>("runtime-stop", [original.reservation.id]),
  );
  expect(originalStop?.usageCapture).toMatchObject({ version: 1 });
  expect(
    store.write((tx) => {
      tx.delete("codex-thread-id", [original.binding.threadId]);
      tx.delete("codex-thread", ["task", original.reservation.id]);
    }),
  ).toBe("recorded");

  // when a distinct attempt tries to bind the same SDK thread
  const foreign = recordExecutionUsage(fixture, {
    runId: "foreign",
    planRef: foreignRef,
    assignmentId: "foreign-assignment",
    attemptId: "foreign-attempt",
    sessionId: "foreign-session",
    chargeUsd: null,
    thread: "missing",
  });
  const second = captureContext(store, "foreign");
  prepareRuntimeStop(store, foreign, false);
  expect(
    store.write((tx) =>
      recordThreadBinding(tx, foreign.reservation, foreign.binding),
    ),
  ).toBe("conflict");
  expect(
    store.read((tx) => tx.get("codex-thread-id", [foreign.binding.threadId])),
  ).toBeNull();

  // and a conflicting claim is supplied through both mutable indexes
  expect(
    store.write((tx) => {
      tx.insert(
        "codex-thread-id",
        [foreign.binding.threadId],
        foreign.reservation.id,
      );
      tx.insert(
        "codex-thread",
        ["foreign", foreign.reservation.id],
        foreign.binding,
      );
    }),
  ).toBe("recorded");
  await recordRuntimeStop(second.c, foreign.reservation, foreign.observation);
  expect(
    (await inventory(second.c, foreign.reservation, foreign.observation))
      ?.observations,
  ).toEqual([]);
  expect(second.price).not.toHaveBeenCalled();
  expect(reportTokens(fixture, "foreign").data.detail).toMatchObject({
    totals: { input: null, output: null, chargeUsd: null },
  });
  expect(
    store.write((tx) => {
      const stop = tx.get<RuntimeStop>("runtime-stop", [
        foreign.reservation.id,
      ]);
      tx.put("runtime-stop", [foreign.reservation.id], {
        ...stop,
        usageCapture: originalStop?.usageCapture,
      });
    }),
  ).toBe("recorded");

  // then neither historical nor current bindings attribute the stolen thread
  expect(reportTokens(fixture, "foreign").data.detail).toMatchObject({
    totals: { input: null, output: null, chargeUsd: null },
    apiEquivalent: { totalUsd: null, complete: false },
  });
  expect(
    (await inventory(second.c, foreign.reservation, foreign.observation))
      ?.observations,
  ).toEqual([]);
  expect(second.price).not.toHaveBeenCalled();
  expect(
    store.read((tx) => tx.get("runtime-stop", [original.reservation.id])),
  ).toEqual(originalStop);

  // and replaying the original receipt still counts it once
  expect(
    store.write((tx) => {
      const key = [original.reservation.target.assignment.attemptId];
      const usage = tx.get<UsageInventory>("usage-inventory", key)!;
      tx.put("usage-inventory", key, {
        ...usage,
        observations: [...usage.observations, ...usage.observations],
      });
    }),
  ).toBe("recorded");
  const report = reportTokens(fixture, "task");
  expect(report.data.detail).toMatchObject({
    coverage: { expectedSegments: 1, observedSegments: 1 },
    totals: { input: 20, output: 4, chargeUsd: null },
    apiEquivalent: {
      totalUsd: "0.00008",
      complete: true,
    },
    segments: [
      { apiEquivalent: { rateSnapshot: { priceDate: "2026-12-27" } } },
    ],
  });
  const path = join(fixture.root, "historical-report.json");
  const exported = fixture.cli([
    "export",
    "task",
    "--role",
    "implementer",
    "--to",
    path,
    "--authorize",
  ]);
  expect(exported.code, exported.stderr).toBe(0);
  const contents = readFileSync(path, "utf8");
  expect(JSON.parse(contents)).toEqual(report.data.detail);
  expect(contents).not.toMatch(
    /sdk-thread|usageCapture|unused-home|gpt-6.2-sol/,
  );
  expect(first.price).not.toHaveBeenCalled();
});

it.each([
  "missing owner",
  "altered owner",
  "altered observation",
  "altered captured counters",
  "altered witness",
  "altered receipt",
  "wrong receipt session",
  "altered reservation",
  "missing forward binding",
] as const)("keeps historical counters unavailable with %s", async (fault) => {
  // given a verified original stop and its exact receipt
  using fixture = taskWorkspace();
  const ref = await approvedPrerequisite(fixture);
  using store = openStorage(fixture.store, "existing");
  const seed = recordExecutionUsage(fixture, {
    runId: "task",
    planRef: ref,
    assignmentId: "assignment",
    sessionId: "session",
    chargeUsd: "0.25",
    thread: "missing",
  });
  const { reservation, binding, observation, receipt } = seed;
  const { c, price } = captureContext(store, "task");
  prepareRuntimeStop(store, seed);
  const owner = { version: 1, reservation, binding };

  // when either the stop's full executing reservation or its reporting evidence is changed
  if (fault === "altered reservation" || fault === "missing forward binding") {
    const supplied =
      fault === "altered reservation"
        ? { ...reservation, expectedVersion: reservation.expectedVersion + 1 }
        : reservation;
    if (fault === "missing forward binding") {
      expect(
        store.write((tx) =>
          tx.delete("codex-thread", ["task", reservation.id]),
        ),
      ).toBe("recorded");
    }
    await expect(recordRuntimeStop(c, supplied, observation)).rejects.toThrow(
      "verified process stop",
    );
    expect(
      store.read((tx) => tx.get("runtime-stop", [reservation.id])),
    ).toBeNull();
    return;
  }
  await recordRuntimeStop(c, reservation, observation);
  const supplied =
    fault === "altered observation"
      ? { ...observation, startedAt: "2026-12-28T00:00:00Z" }
      : fault === "altered captured counters"
        ? { ...observation, usage: { ...observation.usage!, inputTokens: 21 } }
        : observation;
  expect(
    store.write((tx) => {
      if (fault === "missing owner")
        tx.delete("codex-thread-owner", [binding.threadId]);
      if (fault === "altered owner")
        tx.put("codex-thread-owner", [binding.threadId], {
          ...owner,
          binding: { ...binding, sessionId: "other-session" },
        });
      if (supplied !== observation) {
        const stop = tx.get<RuntimeStop>("runtime-stop", [reservation.id]);
        tx.put("runtime-stop", [reservation.id], {
          ...stop,
          observation: supplied,
        });
      }
      if (fault === "altered witness") {
        const stop = tx.get<RuntimeStop>("runtime-stop", [reservation.id])!;
        tx.put("runtime-stop", [reservation.id], {
          ...stop,
          usageCapture: { ...stop.usageCapture, stopDigest: "altered" },
        });
      }
      if (
        fault === "altered receipt" ||
        fault === "wrong receipt session" ||
        fault === "altered captured counters"
      ) {
        const key = [reservation.target.assignment.attemptId];
        const usage = tx.get<UsageInventory>("usage-inventory", key)!;
        const changed =
          fault === "wrong receipt session"
            ? { ...receipt, epoch: "other-session" }
            : { ...receipt, input: 21 };
        tx.put("usage-inventory", key, { ...usage, observations: [changed] });
        tx.put("usage-observation", [receipt.receiptId], changed);
      }
    }),
  ).toBe("recorded");

  // then matching mutable indexes do not override the fault or change recorded billing
  expect(reportTokens(fixture, "task").data.detail).toMatchObject({
    totals: { input: null, output: null, chargeUsd: "0.25" },
    apiEquivalent: { totalUsd: null, complete: false },
  });
  if (fault !== "altered receipt" && fault !== "wrong receipt session") {
    expect((await inventory(c, reservation, supplied))?.observations).toEqual(
      [],
    );
    expect(price).not.toHaveBeenCalled();
  }
});
