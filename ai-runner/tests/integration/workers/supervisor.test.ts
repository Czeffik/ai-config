import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { acquireCustody } from "../../../src/infrastructure/processes/custody.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import {
  startLocalSupervisor,
  withLocalRun,
} from "../../../src/infrastructure/processes/local-supervisor.js";
import { recordDelivery } from "../../../src/domain/coordination/delivery.js";
import { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import type { Epoch } from "../../../src/interfaces/workers/protocol.js";
import { markerExists, waitForEvidence } from "../../fixtures/readiness.js";
import { forkFixture, workerCase } from "../../fixtures/workers/child.js";
import { temporaryHome } from "../sqlite/fixtures.js";
import {
  seedAcceptedPhase,
  seedQuestion,
  seedRun,
} from "../../fixtures/workers/run.js";
import { digest } from "../../unit/delivery/fixtures.js";

const handler = new URL("../../fixtures/workers/handler.ts", import.meta.url);
const execArgv = [
  "--import",
  fileURLToPath(new URL("../sqlite/resolve-typescript.mjs", import.meta.url)),
];

function options(home: string, root: string, runId: string, planRef: string) {
  return {
    home,
    runId,
    planRef,
    execArgv,
    pollMs: 15,
    effectTimeoutMs: 5_000,
    stopGraceMs: 200,
    maxAttempts: 2,
    groups: {
      candidate: { count: 2, handler, replay: "transactional" as const },
      worktree: { count: 1, handler, replay: "transactional" as const },
      usage: { count: 1, handler, replay: "transactional" as const },
    },
    handlerEnvironment: { FIXTURE_ROOT: root },
  };
}

async function waitForWorkerExit(
  home: string,
  runId: string,
  deadline: AbortSignal,
) {
  for (;;) {
    deadline.throwIfAborted();
    using workers = acquireCustody(home, runId, "workers", "exclusive");
    if (workers) return;
    await setTimeout(25, undefined, { signal: deadline });
  }
}

function foreground(
  temp: ReturnType<typeof temporaryHome>,
  owner: ReturnType<typeof seedRun>,
  flags: NodeJS.ProcessEnv,
  signal?: AbortSignal,
) {
  const child = forkFixture<Epoch>(
    new URL("../../fixtures/workers/supervisor-process.ts", import.meta.url),
    [temp.home, owner.runId, owner.planRef],
    {
      execArgv,
      env: { ...flags, FIXTURE_ROOT: temp.root },
      timeout: 3000,
      ...(signal && { signal }),
    },
  );
  return {
    receive: child.receive,
    closed: child.closed,
    async crash() {
      await child.stop();
      expect(await child.closed).toEqual([null, "SIGKILL"]);
    },
    async [Symbol.asyncDispose]() {
      try {
        await child.stop();
      } finally {
        // A crash can leave a worker holding its own lock until its gate opens.
        await waitForWorkerExit(
          temp.home,
          owner.runId,
          AbortSignal.timeout(1000),
        );
      }
    },
  };
}

function ownedSupervisor(config: Parameters<typeof startLocalSupervisor>[0]) {
  const run = startLocalSupervisor(config);
  if (run.kind !== "started") throw Error(run.reason);
  return {
    ...run,
    async [Symbol.asyncDispose]() {
      const stopped = await run.stop(run.epoch);
      if (stopped.kind === "uncertain")
        await waitForWorkerExit(
          config.home,
          config.runId,
          AbortSignal.timeout(1000),
        );
    },
  };
}

it("rejects a directory in place of a worker marker without waiting for a retry", async () => {
  // given: another filesystem object occupies the expected marker path
  using temp = temporaryHome();
  const running = new Promise<never>(() => {});
  // when: the worker is still alive but cannot write its marker
  const attempt = waitForEvidence(
    "worker start",
    running,
    AbortSignal.timeout(1000),
    () => markerExists(temp.root),
  );
  // then: only a missing marker could justify another observation
  await expect(attempt).rejects.toThrow("Expected a regular marker file");
});

it("stops observing a missing worker marker when its deadline expires", async () => {
  // given: the producer stays open without publishing a marker
  using temp = temporaryHome();
  const running = new Promise<never>(() => {});
  const deadline = AbortSignal.timeout(20);
  // when: the readiness window elapses
  const attempt = waitForEvidence("worker start", running, deadline, () =>
    markerExists(join(temp.root, "absent")),
  );
  // then: the observer reports the expired window while the producer is still running
  await expect(attempt).rejects.toMatchObject({ name: "TimeoutError" });
});

it("refuses an accepted run with pending subscriber work without reserving leases", async () => {
  // given: subscriber groups have checkpointed while paused
  using temp = temporaryHome();
  const owner = seedRun(temp.home, "accepted", ["pending"]);
  using ledger = openStorage(temp.home);
  using runner = openSqliteRunner(temp.home);
  const config = options(temp.home, temp.root, owner.runId, owner.planRef);
  const paused = startLocalSupervisor({ ...config, groups: {} });
  if (paused.kind !== "started") throw Error(paused.reason);
  expect(await paused.finished).toMatchObject({
    kind: "checkpointed",
    reason: "quiescent",
    issues: expect.arrayContaining([
      {
        consumer: "candidate",
        eventId: "pending",
        status: "paused",
        generation: 0,
      },
    ]),
  });
  const pending = runner.outbox.pending("candidate");
  expect(pending.map(({ id }) => id)).toEqual(["pending"]);

  // when: the persisted run becomes accepted and someone requests a restart
  expect(seedAcceptedPhase(ledger, owner.runId)).toBe("recorded");
  const started = startLocalSupervisor(config);
  try {
    const result =
      started.kind === "started"
        ? await Promise.race([
            started.finished,
            setTimeout(350, "still-polling", { ref: false }),
          ])
        : started;

    // then: admission refuses promptly and leaves the pending evidence untouched
    const reservations = ledger.read(
      (tx) => tx.all("local-delivery-lease", [owner.runId]).length,
    );
    expect({ result, reservations }).toEqual({
      result: { kind: "rejected", reason: "unapproved-run" },
      reservations: 0,
    });
    expect(runner.outbox.pending("candidate")).toEqual(pending);
    expect(existsSync(join(temp.root, "candidate-pending-1"))).toBe(false);
  } finally {
    if (started.kind === "started") await started.stop(started.epoch);
  }
});

it("checkpoints when a live run reaches the accepted phase", async () => {
  // given: the supervisor stays open while a subscriber group is paused
  using temp = temporaryHome();
  const owner = seedRun(temp.home, "accepted-while-open", ["pending"]);
  using ledger = openStorage(temp.home);
  const config = options(temp.home, temp.root, owner.runId, owner.planRef);
  const started = startLocalSupervisor({
    ...config,
    groups: {},
    keepOpen: true,
  });
  if (started.kind !== "started") throw Error(started.reason);
  try {
    // when: the supervisor observes persisted acceptance
    expect(seedAcceptedPhase(ledger, owner.runId)).toBe("recorded");

    // then: it closes its epoch and records the pending work in the checkpoint
    expect(
      await Promise.race([
        started.finished,
        setTimeout(350, "still-polling", { ref: false }),
      ]),
    ).toMatchObject({
      kind: "checkpointed",
      reason: "run-changed",
      issues: expect.arrayContaining([
        {
          consumer: "candidate",
          eventId: "pending",
          status: "paused",
          generation: 0,
        },
      ]),
    });
    expect(ledger.read((tx) => tx.get("supervisor", [owner.runId]))).toBeNull();
    expect(
      ledger.read((tx) => tx.all("local-delivery-lease", [owner.runId])),
    ).toEqual([]);
  } finally {
    await started.stop(started.epoch);
  }
});

it("drains separate worker groups and isolates two runs in the same store", async (context) => {
  using scope = workerCase(context);
  const deadline = scope.within(4500);
  // given: two approved runs in the same repository and a burst of role completions
  using temp = temporaryHome();
  const first = seedRun(temp.home, "first", ["a", "b", "c"]);
  const second = seedRun(temp.home, "second", ["d"]);
  const gated = join(temp.root, "candidate-a-gate");
  const started = join(temp.root, "candidate-a-1");
  const metric = join(temp.root, "metric.jsonl");
  await using one = ownedSupervisor({
    ...options(temp.home, temp.root, first.runId, first.planRef),
    signal: scope.signal,
    handlerEnvironment: { FIXTURE_ROOT: temp.root, FIXTURE_GATED: "a" },
    telemetry: {
      key: Buffer.alloc(32, 99),
      metric: {
        file: metric,
        providerModule: new URL(
          "../../fixtures/observability/provider.ts",
          import.meta.url,
        ),
      },
    },
  });
  try {
    await using two = ownedSupervisor({
      ...options(temp.home, temp.root, second.runId, second.planRef),
      signal: scope.signal,
    });
    using store = openSqliteRunner(temp.home);
    // when: one candidate process waits and the others drain independently
    // The second run may finish normally while the first is still gated.
    const active = Promise.race([
      one.finished,
      two.finished.then((result) => {
        if (
          result.kind === "checkpointed" &&
          result.reason === "quiescent" &&
          result.issues.length === 0
        )
          return one.finished;
        throw Error(
          "The independent supervisor failed before draining its deliveries",
        );
      }),
    ]);
    await waitForEvidence(
      "independent worker deliveries",
      active,
      deadline,
      async () => {
        if (!markerExists(started) || !markerExists(metric + ".calls"))
          return false;
        const calls = await readFile(metric + ".calls", "utf8");
        if (calls.includes("add-end"))
          throw Error("The metric worker was no longer gated");
        return (
          calls.includes("add-start") &&
          !!store.outbox.state("candidate", first.runId, "b") &&
          !!store.outbox.state("worktree", first.runId, "a") &&
          store.outbox.usage(first.runId).length === 3 &&
          store.outbox.usage(second.runId).length === 1
        );
      },
    );
    expect(await readFile(metric + ".calls", "utf8")).not.toContain("add-end");
    expect(store.outbox.state("candidate", first.runId, "a")).toBeNull();
    expect(store.outbox.state("candidate", second.runId, "a")).toBeNull();
    expect(
      await withLocalRun(temp.home, first.runId, () => {
        throw Error("manual effect ran");
      }),
    ).toMatchObject({ kind: "rejected", reason: "active-supervisor" });
    expect(await one.stop(two.epoch)).toMatchObject({ kind: "rejected" });
    await writeFile(metric + ".release", "");
    await writeFile(gated, "");
    // then: a verified checkpoint follows process exit and each effect is recorded once
    for (const run of [one, two])
      expect(await run.finished).toMatchObject({
        kind: "checkpointed",
        reason: "quiescent",
        issues: [],
      });
    const pids = await Promise.all(
      ["candidate-a-1", "candidate-b-1", "worktree-a-1"].map((file) =>
        readFile(join(temp.root, file), "utf8"),
      ),
    );
    expect(new Set(pids).size).toBe(3);
    expect(pids).not.toContain(String(process.pid));
    expect(store.outbox.pending("candidate")).toEqual([]);
    expect(store.outbox.pending("worktree")).toEqual([]);
    expect(store.outbox.pending("usage")).toEqual([]);
    expect(store.readRun(first.runId)?.sessionsStarted).toBe(3);
    expect(store.readRun(second.runId)?.sessionsStarted).toBe(1);
  } finally {
    // Also release the first epoch if its sibling could not start.
    try {
      await writeFile(metric + ".release", "");
    } finally {
      await writeFile(gated, "");
    }
  }
}, 10_000);

it("retries a stopped transactional worker within its limit and does not replay a committed receipt", async () => {
  // given: two transactional handlers that crash before returning a result
  using temp = temporaryHome();
  const owner = seedRun(temp.home, "retry", ["recoverable", "exhausted"]);
  const config = {
    ...options(temp.home, temp.root, owner.runId, owner.planRef),
    handlerEnvironment: {
      FIXTURE_ROOT: temp.root,
      FIXTURE_CRASH_FIRST: "recoverable",
      FIXTURE_CRASH_ALWAYS: "exhausted",
    },
  };
  // when: the first worker dies and the exhausted event reaches its limit
  const started = startLocalSupervisor(config);
  if (started.kind !== "started") throw Error(started.reason);
  const settled = await started.finished;
  expect(settled).toMatchObject({
    kind: "checkpointed",
    issues: [
      {
        consumer: "candidate",
        eventId: "exhausted",
        status: "failed",
        generation: 2,
      },
    ],
  });
  const replay = startLocalSupervisor({ ...config, maxAttempts: 3 });
  if (replay.kind !== "started") throw Error(replay.reason);
  if (settled.kind !== "checkpointed") throw Error(settled.reason);
  expect(await replay.finished).toMatchObject({ issues: settled.issues });
  // then: the first event commits exactly once and the second releases no follow-up
  using store = openSqliteRunner(temp.home);
  expect(store.events(owner.runId)).toContainEqual(
    expect.objectContaining({
      id: "candidate:recoverable",
      causes: "recoverable",
    }),
  );
  expect(store.events(owner.runId)).not.toContainEqual(
    expect.objectContaining({ id: "candidate:exhausted" }),
  );
  expect(store.outbox.pending("candidate").map(({ id }) => id)).toEqual([
    "exhausted",
  ]);
  expect(store.outbox.usage(owner.runId)).toHaveLength(2);
  expect(existsSync(join(temp.root, "candidate-recoverable-2"))).toBe(true);
  expect(existsSync(join(temp.root, "candidate-exhausted-3"))).toBe(false);
});

it("reconciles an inherited external delivery after it expires under continuous new custody", async (context) => {
  using scope = workerCase(context);
  // given: an external handler that continues after its supervisor dies
  using temp = temporaryHome();
  const owner = seedRun(temp.home, "interrupted", ["orphan"]);
  using store = openSqliteRunner(temp.home);
  const event = {
    kind: "claim" as const,
    eventId: "orphan",
    consumer: "candidate" as const,
    worker: "inspect",
    leaseId: "observe",
    now: Date.now(),
    until: Date.now() + 1,
  };
  const gate = join(temp.root, "candidate-orphan-gate");
  await using child = foreground(
    temp,
    owner,
    {
      FIXTURE_GATED: "orphan",
      FIXTURE_IGNORE_ABORT: "yes",
      FIXTURE_TIMEOUT_MS: "2500",
      FIXTURE_EXTERNAL_RECEIPT: "yes",
    },
    scope.signal,
  );
  try {
    const oldEpoch = await child.receive();
    await waitForEvidence(
      "orphan start",
      child.closed,
      scope.within(1000),
      () => markerExists(join(temp.root, "candidate-orphan-1")),
    );
    const inherited = store.outbox.facts(event)!.row!;
    expect(inherited.status).toBe("leased");
    await child.crash();
    const config = {
      ...options(temp.home, temp.root, owner.runId, owner.planRef),
      signal: scope.signal,
    };
    // when: two independent entry points try to take over while the worker still holds custody
    const attempt = startLocalSupervisor(config);
    if (attempt.kind === "started") await attempt.stop(attempt.epoch);
    expect(attempt).toEqual({
      kind: "rejected",
      reason: "workers-still-owned",
    });
    expect(
      await withLocalRun(temp.home, owner.runId, () => {
        throw Error("manual effect ran");
      }),
    ).toEqual({ kind: "rejected", reason: "workers-still-owned" });
    expect(store.outbox.facts(event)?.row).toEqual(inherited);
    await writeFile(gate, "");
    await waitForWorkerExit(temp.home, owner.runId, scope.within(1000));
    expect(Date.now()).toBeLessThan(inherited.until);
    // then: a replacement proves custody before expiry and adopts the same row once due
    const resumed = startLocalSupervisor({ ...config, keepOpen: true });
    if (resumed.kind !== "started") throw Error(resumed.reason);
    let checkpoint;
    try {
      expect(await resumed.stop(oldEpoch)).toMatchObject({ kind: "rejected" });
      expect(store.outbox.facts(event)?.row).toEqual(inherited);
      await waitForEvidence(
        "inherited lease expiry",
        resumed.finished,
        scope.within(6000),
        () => store.outbox.facts(event)?.row?.status !== "leased",
      );
      expect(store.outbox.facts(event)?.row).toEqual({
        ...inherited,
        status: "uncertain",
      });
      expect(Date.now()).toBeGreaterThanOrEqual(inherited.until);
      using ledger = openStorage(temp.home);
      expect(ledger.read((tx) => tx.get("supervisor", [owner.runId]))).toEqual(
        resumed.epoch,
      );
    } finally {
      checkpoint = await resumed.stop(resumed.epoch);
    }
    expect(checkpoint).toMatchObject({
      kind: "checkpointed",
      issues: [
        {
          eventId: "orphan",
          consumer: "candidate",
          status: "uncertain",
          generation: 1,
        },
      ],
    });
    const row = store.outbox.facts(event)!.row!;
    expect(row).toEqual({ ...inherited, status: "uncertain" });
    expect(store.outbox.state("candidate", owner.runId, "orphan")).toBeNull();
    expect(store.outbox.state("worktree", owner.runId, "orphan")).toBeTruthy();
    expect(store.outbox.usage(owner.runId)).toHaveLength(1);
    expect(existsSync(join(temp.root, "candidate-orphan-2"))).toBe(false);

    // and: a current manual inspection observes the exact externally durable receipt
    expect(
      JSON.parse(
        await readFile(join(temp.root, "external-orphan.json"), "utf8"),
      ),
    ).toEqual({
      runId: owner.runId,
      eventId: row.eventId,
      generation: row.generation,
      leaseId: row.leaseId,
    });
    const result = await withLocalRun(temp.home, owner.runId, async (scope) => {
      const observation = {
        id: "external-orphan-inspection",
        row,
        disposition: "acknowledged" as const,
      };
      expect(
        scope.outbox.reconcile({
          ...observation,
          row: { ...row, generation: row.generation + 1 },
        }),
      ).toBe("conflict");
      expect(store.outbox.reconcile(observation)).toBe("conflict");
      expect(scope.outbox.reconcile(observation)).toBe("recorded");
      const command = {
        kind: "reconcile" as const,
        eventId: row.eventId,
        consumer: row.consumer,
        worker: row.worker,
        leaseId: row.leaseId,
        generation: row.generation,
        inspectionId: observation.id,
        now: Date.now(),
      };
      const resolution = await recordDelivery(
        command,
        scope.outbox.facts(command)!,
        scope.outbox.port(command),
      );
      expect(
        await recordDelivery(
          command,
          scope.outbox.facts(command)!,
          scope.outbox.port(command),
        ),
      ).toMatchObject({ kind: "duplicate" });
      return resolution;
    });
    expect(result).toMatchObject({
      kind: "completed",
      value: {
        kind: "recorded",
        delivery: { ...inherited, status: "acknowledged" },
      },
    });
    expect(store.outbox.pending("candidate")).toEqual([]);
    expect(existsSync(join(temp.root, "candidate-orphan-2"))).toBe(false);
  } finally {
    await writeFile(gate, "");
  }
}, 10_000);

it("stops a non-cooperative worker within the bound and preserves independent usage", async () => {
  // given: an external effect with an unavailable telemetry sink
  using temp = temporaryHome();
  const owner = seedRun(temp.home, "stopped", ["stop"]);
  const standard = options(temp.home, temp.root, owner.runId, owner.planRef);
  using store = openSqliteRunner(temp.home);
  const started = startLocalSupervisor({
    ...standard,
    effectTimeoutMs: 5_000,
    stopGraceMs: 60,
    groups: {
      ...standard.groups,
      candidate: { count: 1, handler, replay: "inspect" },
    },
    handlerEnvironment: {
      FIXTURE_ROOT: temp.root,
      FIXTURE_GATED: "stop",
      FIXTURE_IGNORE_TERM: "yes",
    },
    telemetry: {
      key: Buffer.alloc(32, 99),
      log: join(temp.root, "missing", "diag.jsonl"),
    },
  });
  if (started.kind !== "started") throw Error(started.reason);
  try {
    // and: the candidate has started and independent deliveries have committed
    await waitForEvidence(
      "independent delivery before stop",
      started.finished,
      AbortSignal.timeout(1000),
      () =>
        markerExists(join(temp.root, "candidate-stop-1")) &&
        !!store.outbox.state("worktree", owner.runId, "stop") &&
        store.outbox.usage(owner.runId).length > 0,
    );
    expect(store.outbox.state("worktree", owner.runId, "stop")).toEqual({
      projected: true,
    });
    expect(store.outbox.usage(owner.runId)).toMatchObject([{ chargeUsd: "1" }]);
    // when: the operator stops the run
    const requested = performance.now();
    const stopped = await started.stop(started.epoch);
    // then: a verified stop retains the interrupted effect and does not erase the charge
    expect(performance.now() - requested).toBeLessThan(3_000);
    expect(stopped).toMatchObject({
      kind: "checkpointed",
      reason: "operator-stop",
      issues: [{ consumer: "candidate", eventId: "stop", status: "uncertain" }],
    });
    expect(store.outbox.state("candidate", owner.runId, "stop")).toBeNull();
    expect(store.readRun(owner.runId)?.spentUsd).toBe("1");
  } finally {
    await started.stop(started.epoch);
  }
});

it("restores the named operator question on each restart and applies only an authorized exact answer", async () => {
  // given: a question for the owner and an independent settled role
  using temp = temporaryHome();
  const owner = seedRun(temp.home, "question", ["independent"]);
  const { question, authority } = seedQuestion(temp.home, owner);
  const config = options(temp.home, temp.root, owner.runId, owner.planRef);
  const initial = startLocalSupervisor(config);
  if (initial.kind !== "started") throw Error(initial.reason);
  expect(await initial.finished).toMatchObject({
    kind: "checkpointed",
    questions: [question],
  });
  // when: the owner explicitly resumes and supplies a named decision
  const resumed = startLocalSupervisor({ ...config, keepOpen: true });
  if (resumed.kind !== "started") throw Error(resumed.reason);
  using store = openSqliteRunner(temp.home);
  try {
    expect(resumed.pendingQuestions()).toEqual([question]);
    expect(
      store.outbox.state("candidate", owner.runId, "independent"),
    ).toBeTruthy();
    const run = store.readRun(owner.runId)!;
    const answer = {
      state: run.state,
      planRef: owner.planRef,
      digest,
      operator: authority.actor,
      authority,
      expectedVersion: run.version,
      eventId: "answer",
      observedHead: run.state.head,
      links: [],
      workerEffects: [],
      question,
      generation: 1,
      answer: "Use the existing behavior.",
      answerKind: "clarification",
      at: "2026-01-01T00:03:00Z",
    };
    expect(await resumed.answer(initial.epoch, answer)).toMatchObject({
      kind: "rejected",
    });
    expect(
      await resumed.answer(resumed.epoch, { ...answer, generation: 2 }),
    ).toMatchObject({ kind: "rejected" });
    expect(
      await resumed.answer(resumed.epoch, {
        ...answer,
        authority: { ...authority, proofId: "untrusted" },
      }),
    ).toMatchObject({ kind: "rejected" });
    expect(await resumed.answer(resumed.epoch, answer)).toMatchObject({
      kind: "answered",
      questionId: question.id,
      generation: 1,
    });
    // then: the answer is durable and restarting for the question did not start another role
    expect(resumed.pendingQuestions()).toEqual([]);
    expect(store.readRun(owner.runId)?.sessionsStarted).toBe(1);
    expect(
      store
        .events(owner.runId)
        .filter((event) => (event as { id: string }).id === "answer"),
    ).toHaveLength(1);
  } finally {
    await resumed.stop(resumed.epoch);
  }
  const last = startLocalSupervisor(config);
  if (last.kind !== "started") throw Error(last.reason);
  expect(await last.finished).toMatchObject({
    kind: "checkpointed",
    questions: [],
  });
});

it("reopens after the foreground process dies following acknowledgement without repeating the effect", async () => {
  // given: a foreground process that stays open after a durable acknowledgement
  using temp = temporaryHome();
  const owner = seedRun(temp.home, "acknowledged", ["acked"]);
  await using child = foreground(temp, owner, {
    FIXTURE_TRANSACTIONAL: "yes",
    FIXTURE_KEEP_OPEN: "yes",
  });
  using store = openSqliteRunner(temp.home);
  await child.receive();
  await waitForEvidence(
    "acknowledgement",
    child.closed,
    AbortSignal.timeout(1000),
    () => !!store.outbox.state("candidate", owner.runId, "acked"),
  );
  // when: the foreground process dies and the owner explicitly resumes
  await child.crash();
  const resumed = startLocalSupervisor(
    options(temp.home, temp.root, owner.runId, owner.planRef),
  );
  if (resumed.kind !== "started") throw Error(resumed.reason);
  // then: the acknowledgement and first local effect remain unique
  expect(await resumed.finished).toMatchObject({
    kind: "checkpointed",
    issues: [],
  });
  expect(store.outbox.pending("candidate")).toEqual([]);
  expect(store.outbox.usage(owner.runId)).toHaveLength(1);
  expect(existsSync(join(temp.root, "candidate-acked-2"))).toBe(false);
});

it("retains worker custody after result IPC until the old process actually exits", async () => {
  // given: a prior consumer with a live handle after returning a result
  using temp = temporaryHome();
  const owner = seedRun(temp.home, "retained", ["retained"]);
  const released = join(temp.root, "release-retained-worker");
  const disconnected = join(temp.root, "retained-worker-disconnected");
  await using child = foreground(temp, owner, { FIXTURE_RETAIN_HANDLE: "yes" });
  try {
    await child.receive();
    await waitForEvidence(
      "worker disconnect",
      child.closed,
      AbortSignal.timeout(1000),
      () => markerExists(disconnected),
    );
    // when: result IPC has closed and the old foreground process dies
    await child.crash();
    const config = options(temp.home, temp.root, owner.runId, owner.planRef);
    const attempt = startLocalSupervisor(config);
    if (attempt.kind === "started") await attempt.stop(attempt.epoch);
    expect(attempt).toEqual({
      kind: "rejected",
      reason: "workers-still-owned",
    });
    expect(
      await withLocalRun(temp.home, owner.runId, () => {
        throw Error("entered while the retained worker was alive");
      }),
    ).toEqual({ kind: "rejected", reason: "workers-still-owned" });
    // then: a new epoch is available once the old process can actually exit
    await writeFile(released, "");
    await vi.waitFor(async () =>
      expect(
        await withLocalRun(temp.home, owner.runId, () => "worker stopped"),
      ).toEqual({ kind: "completed", value: "worker stopped" }),
    );
  } finally {
    await writeFile(released, "");
  }
});

it("drains and relinquishes foreground custody when optional telemetry setup fails", async () => {
  // given: an approved delivery and an unusable diagnostic provider
  using temp = temporaryHome();
  const owner = seedRun(temp.home, "telemetry-init", ["telemetry-init"]);
  const config = options(temp.home, temp.root, owner.runId, owner.planRef);
  // when: starting through the same admission path as a healthy supervisor
  const started = startLocalSupervisor({
    ...config,
    telemetry: {
      key: Buffer.alloc(32),
      metric: {
        file: join(temp.root, "metric.jsonl"),
        providerModule: new URL("https://unused.invalid/invalid"),
      },
    },
  });
  if (started.kind !== "started") throw Error(started.reason);
  // then: delivery commits and guarded manual admission can acquire a later epoch
  expect(await started.finished).toMatchObject({
    kind: "checkpointed",
    issues: [],
  });
  using store = openSqliteRunner(temp.home);
  expect(store.outbox.usage(owner.runId)).toHaveLength(1);
  expect(
    await withLocalRun(temp.home, owner.runId, () => "manual admission"),
  ).toEqual({ kind: "completed", value: "manual admission" });
  const retried = startLocalSupervisor(config);
  if (retried.kind !== "started") throw Error(retried.reason);
  expect(await retried.finished).toMatchObject({
    kind: "checkpointed",
    issues: [],
  });
});

it("leaves a CLI writer's exact epoch and recovery witness under its control", async () => {
  // given: the legacy CLI's atomic current authority and separate writer observation
  using temp = temporaryHome();
  const owner = seedRun(temp.home, "manual-first", []);
  using ledger = openStorage(temp.home);
  const scope = [owner.runId];
  const manual = { runId: owner.runId, token: "cli-writer" };
  const witness = { supervisor: manual, pid: process.pid };
  expect(
    ledger.write((tx) => {
      tx.insert("supervisor", scope, manual);
      tx.insert("cli-supervisor", scope, witness);
    }),
  ).toBe("recorded");
  const config = options(temp.home, temp.root, owner.runId, owner.planRef);
  // when: both guarded local entry points try to take over without CLI reconciliation
  const started = startLocalSupervisor({ ...config, keepOpen: true });
  if (started.kind === "started") await started.stop(started.epoch);
  expect(started).toMatchObject({ kind: "rejected" });
  expect(
    await withLocalRun(temp.home, owner.runId, () => {
      throw Error("entered while a manual writer owns the run");
    }),
  ).toMatchObject({ kind: "rejected" });
  // then: the original writer can still verify and clear exactly its own authority
  expect(
    ledger.write((tx) => {
      tx.expect("supervisor", scope, manual);
      tx.expect("cli-supervisor", scope, witness);
      tx.delete("cli-supervisor", scope);
      tx.delete("supervisor", scope);
    }),
  ).toBe("recorded");
  const resumed = startLocalSupervisor(config);
  if (resumed.kind !== "started") throw Error(resumed.reason);
  expect(await resumed.finished).toMatchObject({ kind: "checkpointed" });
});

it("retains the managed epoch at shutdown until durable worker exit can be checked", async () => {
  // given: a live run and a shared worker lock still held during shutdown
  using temp = temporaryHome();
  const owner = seedRun(temp.home, "uncertain-shutdown", []);
  const config = options(temp.home, temp.root, owner.runId, owner.planRef);
  using ledger = openStorage(temp.home);
  await using started = ownedSupervisor({ ...config, keepOpen: true });
  const key = [owner.runId];
  {
    using worker = acquireCustody(
      ledger.home,
      owner.runId,
      "workers",
      "shared",
    );
    if (!worker) throw Error("worker lock missing");
    // when: the foreground stops and cannot prove that worker custody was released
    expect(await started.stop(started.epoch)).toMatchObject({
      kind: "uncertain",
    });
    // then: F3e's unowned-run guard still cannot claim the resource
    expect(ledger.write((tx) => tx.expect("supervisor", key, null))).toBe(
      "conflict",
    );
    const attempt = startLocalSupervisor(config);
    if (attempt.kind === "started") await attempt.stop(attempt.epoch);
    expect(attempt).toEqual({
      kind: "rejected",
      reason: "workers-still-owned",
    });
    expect(ledger.read((tx) => tx.get("supervisor", key))).toEqual(
      started.epoch,
    );
  }
  expect(ledger.write((tx) => tx.expect("supervisor", key, null))).toBe(
    "conflict",
  );
  const resumed = startLocalSupervisor(config);
  if (resumed.kind !== "started") throw Error(resumed.reason);
  expect(await resumed.finished).toMatchObject({ kind: "checkpointed" });
  expect(ledger.read((tx) => tx.get("supervisor", key))).toBeNull();
});
