import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { same } from "../../domain/coordination/identity.js";
import { evaluatePlanAuthorization } from "../../domain/plans/lifecycle.js";
import { answerExecutionQuestion } from "../../domain/delivery/questions.js";
import {
  consumer,
  sameTransactionalHandler,
  type Consumer,
  type Epoch,
  type Replay,
} from "../../interfaces/workers/protocol.js";
import {
  drainDeliveries,
  type DrainPort,
  type LeaseOwner,
  type Policy,
} from "../../interfaces/workers/drain.js";
import { createLocalTelemetry } from "../observability/local.js";
import { observeDeliveryPort } from "../observability/ports.js";
import { openSqliteRunner, sqliteRunner } from "../sqlite/index.js";
import {
  claimManagedSupervisor,
  currentRun,
  digest,
  requireApproval,
  releaseManagedSupervisor,
  runOwner,
  writeRun,
} from "../sqlite/ledger.js";
import {
  adoptExpiredInspectLeases,
  captureStoppedInspectLeases,
  currentDeliveryPlan,
  outbox,
} from "../sqlite/outbox.js";
import { questions } from "../sqlite/questions.js";
import { captureStoppedSyncCheck } from "../sqlite/sync.js";
import { Conflict, openStorage, requireCurrent } from "../sqlite/storage.js";
import { executeDelivery } from "./consumer.js";
import { acquireCustody } from "./custody.js";
import { readTransactionalHandler } from "./handler-implementation.js";
import {
  foregroundAnswerRoute,
  type OperatorAnswerResult,
  type OperatorDecision,
} from "./operator-answers.js";

export type OperatorAnswerHandler = (
  decision: OperatorDecision,
  id: string,
  ports: ReturnType<ReturnType<typeof sqliteRunner>["run"]>,
) => Promise<OperatorAnswerResult>;

type Group = Readonly<{ count: number; handler: URL; replay: Replay }>;
type Options = Readonly<{
  home: string;
  runId: string;
  planRef: string;
  groups: Partial<Record<Consumer, Group>>;
  pollMs: number;
  effectTimeoutMs: number;
  stopGraceMs: number;
  maxAttempts: number;
  keepOpen?: boolean;
  signal?: AbortSignal;
  execArgv?: readonly string[];
  handlerEnvironment?: Readonly<NodeJS.ProcessEnv>;
  telemetry?: Parameters<typeof createLocalTelemetry>[0];
  operatorAnswer?: OperatorAnswerHandler;
}>;
type Store = ReturnType<typeof openStorage>;
type Rejection =
  | "active-supervisor"
  | "workers-still-owned"
  | "unknown-run"
  | "unapproved-run"
  | "authority-lost"
  | "invalid-configuration";
const rejected = (reason: Rejection) => ({ kind: "rejected" as const, reason });
const epochAt = (store: Store, id: string) =>
  store.read((tx) => tx.get<Epoch>("supervisor", [id]));

function acquireRun(store: Store, runId: string, approve?: () => boolean) {
  const foreground = acquireCustody(
    store.home,
    runId,
    "foreground",
    "exclusive",
  );
  if (!foreground) return rejected("active-supervisor");
  let retained = false;
  let claimed: Epoch | null = null;
  try {
    using workers = acquireCustody(store.home, runId, "workers", "exclusive");
    if (!workers) return rejected("workers-still-owned");
    if (!store.read((tx) => currentRun(tx, runId)))
      return rejected("unknown-run");
    if (approve && !approve()) return rejected("unapproved-run");
    const epoch = claimManagedSupervisor(store, runId, (tx, previous) =>
      captureStoppedSyncCheck(tx, runId, previous),
    );
    if (!epoch) return rejected("authority-lost");
    claimed = epoch;
    if (
      captureStoppedInspectLeases(store, epoch, { foreground, workers }) !==
      "recorded"
    )
      return rejected("authority-lost");
    const initial = adoptExpiredInspectLeases(store, epoch);
    if (!initial) return rejected("authority-lost");
    let nextExpiry = initial.nextExpiry;
    retained = true;
    return {
      kind: "acquired" as const,
      epoch,
      recoverExpired() {
        if (nextExpiry !== null && nextExpiry <= Date.now()) {
          const recovery = adoptExpiredInspectLeases(store, epoch);
          if (!recovery) return "authority-lost" as const;
          nextExpiry = recovery.nextExpiry;
        }
        return nextExpiry === null ? ("idle" as const) : ("waiting" as const);
      },
      relinquish(exitVerified = true) {
        try {
          if (!exitVerified) return;
          using stopped = acquireCustody(
            store.home,
            runId,
            "workers",
            "exclusive",
          );
          if (stopped) releaseManagedSupervisor(store, epoch);
        } finally {
          foreground[Symbol.dispose]();
        }
      },
    };
  } finally {
    if (!retained) {
      try {
        if (claimed) releaseManagedSupervisor(store, claimed);
      } finally {
        foreground[Symbol.dispose]();
      }
    }
  }
}

/** Manual effects take the same exclusive run custody as foreground execution. */
export async function withLocalRun<T>(
  home: string,
  runId: string,
  operation: (
    scope: ReturnType<ReturnType<typeof openSqliteRunner>["run"]>,
    epoch: Epoch,
  ) => Promise<T> | T,
) {
  using store = openStorage(home);
  const custody = acquireRun(store, runId);
  if (custody.kind !== "acquired") return custody;
  try {
    using runner = openSqliteRunner(store.home);
    return {
      kind: "completed" as const,
      value: await operation(runner.run(custody.epoch), custody.epoch),
    };
  } finally {
    custody.relinquish();
  }
}

function validOptions(o: Options) {
  const limit = (n: number, min: number, max: number) =>
    Number.isSafeInteger(n) && n >= min && n <= max;
  return (
    !!o.runId.trim() &&
    !!o.planRef.trim() &&
    limit(o.pollMs, 1, 1000) &&
    limit(o.effectTimeoutMs, 1, 3_600_000) &&
    limit(o.stopGraceMs, 1, 10_000) &&
    limit(o.maxAttempts, 1, 100) &&
    Object.entries(o.groups).every(
      ([name, group]) =>
        consumer.safeParse(name).success &&
        group &&
        limit(group.count, 0, 32) &&
        group.handler.protocol === "file:" &&
        (group.replay === "transactional" || group.replay === "inspect"),
    )
  );
}

function optionalTelemetry(options: Options["telemetry"]) {
  if (!options) return undefined;
  try {
    const { metric, span, ...local } = options;
    const available = (sink: typeof metric) =>
      !sink?.providerModule || sink.providerModule.protocol === "file:"
        ? sink
        : undefined;
    const metrics = available(metric);
    const traces = available(span);
    return createLocalTelemetry({
      ...local,
      ...(metrics ? { metric: metrics } : {}),
      ...(traces ? { span: traces } : {}),
    });
  } catch {
    // A diagnostic setup failure must not retain custody or stop delivery.
    return undefined;
  }
}

/** Starts only the named approved run. The caller owns foreground lifetime and cancellation. */
export function startLocalSupervisor(o: Options) {
  if (!validOptions(o) || o.signal?.aborted)
    return rejected("invalid-configuration");
  o = Object.freeze({ ...o });
  const env = { ...o.handlerEnvironment };
  const execArgv = [...(o.execArgv ?? [])];
  const groups = Object.fromEntries(
    consumer.options.map((name) => {
      const group = o.groups[name];
      if (!group) return [name, undefined];
      const handler = group.handler.href;
      fileURLToPath(handler);
      return [
        name,
        {
          count: group.count,
          replay: group.replay,
          handler,
          implementation:
            group.replay === "transactional"
              ? (readTransactionalHandler(handler, { env, execArgv })
                  ?.implementation ?? null)
              : null,
        },
      ];
    }),
  ) as Record<Consumer, Policy | undefined>;

  const store = openStorage(o.home);
  const approved = () =>
    store.read((tx) => {
      const delivery = currentDeliveryPlan(tx, o.runId, o.planRef);
      if (!delivery) return false;
      const { run, plan } = delivery;
      if (
        !plan.approval ||
        !plan.review ||
        evaluatePlanAuthorization({
          state: run.state,
          planRef: o.planRef,
          operator: run.state.owner,
          repository: run.state.repository,
          head: plan.head,
          digest,
        }).kind !== "eligible"
      )
        return false;
      try {
        requireApproval(
          tx,
          run,
          run.state,
          { actor: run.state.owner, proofId: plan.approval.proofId },
          plan.review.receiptId,
          plan.approval.proofId,
        );
        return true;
      } catch (error) {
        if (error instanceof Conflict) return false;
        throw error;
      }
    });
  let custody: ReturnType<typeof acquireRun>;
  try {
    custody = acquireRun(store, o.runId, approved);
  } catch (error) {
    store[Symbol.dispose]();
    throw error;
  }
  if (custody.kind !== "acquired") {
    store[Symbol.dispose]();
    return custody;
  }
  try {
    return superviseOwnedRun(o, {
      store,
      custody,
      approved,
      groups,
      env,
      execArgv,
    });
  } catch (error) {
    try {
      custody.relinquish();
    } finally {
      store[Symbol.dispose]();
    }
    throw error;
  }
}

function superviseOwnedRun(
  o: Options,
  {
    store,
    custody,
    approved,
    groups,
    env,
    execArgv,
  }: {
    store: Store;
    custody: Extract<ReturnType<typeof acquireRun>, { kind: "acquired" }>;
    approved: () => boolean;
    groups: Readonly<Record<Consumer, Policy | undefined>>;
    env: Readonly<NodeJS.ProcessEnv>;
    execArgv: readonly string[];
  },
) {
  const { epoch, relinquish } = custody;
  const operatorAnswer = o.operatorAnswer;
  const answerRoute =
    operatorAnswer && foregroundAnswerRoute(store, epoch, o.planRef);
  const run = () => store.read((tx) => currentRun(tx, o.runId));
  const stop = new AbortController();
  const onAbort = () => stop.abort();
  o.signal?.addEventListener("abort", onAbort, { once: true });
  let active = true;
  const current = () => active && same(epochAt(store, o.runId), epoch);
  const box = outbox(store, epoch, (tx, event, previous, command) => {
    const earlier = tx.get<LeaseOwner>("local-delivery-lease", [
      event.runId,
      previous.leaseId,
    ]);
    const next = tx.get<LeaseOwner>("local-delivery-lease", [
      event.runId,
      command.leaseId,
    ]);
    const matches = (lease: LeaseOwner, worker: string, id: string) =>
      lease.runId === event.runId &&
      lease.planRef === event.planRef &&
      lease.eventId === event.id &&
      lease.consumer === command.consumer &&
      lease.leaseId === id &&
      lease.worker === worker;
    return (
      !!earlier &&
      !!next &&
      matches(earlier, previous.worker, previous.leaseId) &&
      matches(next, command.worker, command.leaseId) &&
      same(next.epoch, epoch) &&
      sameTransactionalHandler(earlier, next) &&
      next.maxAttempts <= earlier.maxAttempts &&
      previous.generation < next.maxAttempts
    );
  });
  const telemetry = optionalTelemetry(o.telemetry);
  const observe: NonNullable<typeof telemetry>["observe"] = telemetry
    ? telemetry.observe.bind(telemetry)
    : async (_name, _identity, action) => action();
  const questionPort = questions(store, epoch);
  const pendingQuestions = () => {
    const state = active ? run() : null;
    return state ? questionPort.pending(runOwner(state)) : [];
  };

  const port: DrainPort = {
    current,
    cancel: onAbort,
    recoverExpired: custody.recoverExpired,
    canDispatch: () => current() && approved(),
    pending: (group) =>
      box
        .pending(group)
        .filter(
          (event) => event.runId === o.runId && event.planRef === o.planRef,
        ),
    facts: (command) => box.facts(command),
    port: (command, work) => {
      const delivery = box.port(command, {
        ...(work?.changes ? { changes: work.changes } : {}),
        ...(work?.followUps ? { followUps: work.followUps } : {}),
      });
      const guarded = {
        apply: async (...args: Parameters<typeof delivery.apply>) => {
          if (
            !current() ||
            args[0].event.runId !== epoch.runId ||
            args[0].event.planRef !== o.planRef
          )
            return "conflict" as const;
          return delivery.apply(...args);
        },
      };
      return telemetry ? observeDeliveryPort(telemetry, guarded) : guarded;
    },
    lease: (id) =>
      store.read((tx) =>
        tx.get<LeaseOwner>("local-delivery-lease", [o.runId, id]),
      ),
    prepare: (owner) =>
      writeRun(store, epoch, o.runId, (tx) => {
        requireCurrent(currentDeliveryPlan(tx, o.runId, owner.planRef));
        tx.insert("local-delivery-lease", [o.runId, owner.leaseId], owner);
      }) === "recorded",
    execute: (job, binding) => {
      const identity = {
        runId: o.runId,
        eventId: job.event.id,
        attemptId: job.event.attemptId,
        category: job.consumer,
      };
      return observe("effect", identity, () =>
        observe("process", identity, () =>
          executeDelivery({
            home: store.home,
            epoch,
            binding,
            job,
            execArgv,
            env,
            timeoutMs: o.effectTimeoutMs,
            graceMs: o.stopGraceMs,
            signal: stop.signal,
            current: port.canDispatch,
          }),
        ),
      );
    },
    now: Date.now,
    id: randomUUID,
    wait: () =>
      setTimeout(o.pollMs, undefined, { signal: stop.signal }).catch(
        () => undefined,
      ),
  };

  async function supervise() {
    let exitVerified = false;
    try {
      const result = await observe("command", { runId: o.runId }, () =>
        drainDeliveries(
          {
            epoch,
            groups,
            leaseMs: o.effectTimeoutMs + 2 * o.stopGraceMs + 1000,
            maxAttempts: o.maxAttempts,
            keepOpen: o.keepOpen ?? false,
            signal: stop.signal,
          },
          port,
        ),
      );
      using workers = acquireCustody(
        store.home,
        o.runId,
        "workers",
        "exclusive",
      );
      exitVerified = !!workers && !result.unconfirmedExit;
      if (!exitVerified || !current())
        return {
          kind: "uncertain" as const,
          ...result,
          questions: pendingQuestions(),
        };
      const checkpoint = {
        kind: "checkpointed" as const,
        epochDigest: digest(epoch.token),
        ...result,
        questions: pendingQuestions(),
      };
      return writeRun(store, epoch, o.runId, (tx) =>
        tx.put("local-checkpoint", [o.runId], checkpoint),
      ) === "recorded"
        ? checkpoint
        : { ...checkpoint, kind: "uncertain" as const };
    } catch {
      return {
        kind: "uncertain" as const,
        reason: "supervisor-failure" as const,
        questions: pendingQuestions(),
      };
    } finally {
      active = false;
      o.signal?.removeEventListener("abort", onAbort);
      try {
        try {
          answerRoute?.close();
        } finally {
          relinquish(exitVerified);
        }
      } finally {
        store[Symbol.dispose]();
        await telemetry?.close?.().catch(() => undefined);
      }
    }
  }

  const finished = supervise();
  return {
    kind: "started" as const,
    epoch,
    finished,
    pendingQuestions,
    async stop(command: Epoch) {
      if (!same(command, epoch)) return rejected("authority-lost");
      stop.abort();
      return finished;
    },
    async answerPending() {
      if (!current() || stop.signal.aborted || !answerRoute || !operatorAnswer)
        return;
      const ports = sqliteRunner(store).run(epoch);
      await answerRoute.service((decision, id, record) =>
        operatorAnswer(decision, id, {
          ...ports,
          questions: questions(store, epoch, record),
        }),
      );
    },
    async answer(command: Epoch, raw: unknown) {
      if (!same(command, epoch) || !current() || stop.signal.aborted)
        return rejected("authority-lost");
      return observe("command", { runId: o.runId }, () =>
        answerExecutionQuestion(raw, questionPort.answer),
      );
    },
  };
}

export function localCheckpoint(home: string, runId: string) {
  using store = openStorage(home);
  return store.read((tx) => tx.get("local-checkpoint", [runId]));
}
