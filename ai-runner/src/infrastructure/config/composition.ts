import type { TargetPin } from "../../domain/conflicts/target.js";
import { createLocalTelemetry } from "../observability/local.js";
import type { BoundaryTelemetry } from "../observability/local.js";
import {
  withLocalRun,
  startLocalSupervisor,
} from "../processes/local-supervisor.js";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { DockerChecker } from "../checks/docker.js";
import { readSubject } from "../../domain/delivery/subject.js";
import { join, dirname, isAbsolute } from "node:path";
import type { Worktree } from "../../domain/coordination/identity.js";
import { selectWork } from "../../domain/delivery/action.js";
import { digest, writeRun } from "../sqlite/ledger.js";
import { lstatSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { pathToFileURL } from "node:url";
import type { ApprovedProfile } from "../../domain/contracts.js";
import { deliver } from "../../interfaces/application/delivery.js";
import type {
  DeliveryApplication,
  DeliveryStep,
  ManualStep,
} from "../../interfaces/application/delivery.js";
import { CliError, confirmation, required } from "../../interfaces/cli/cli.js";
import type { Request } from "../../interfaces/cli/cli.js";
import { consumer } from "../../interfaces/workers/protocol.js";
import { harnessDigest } from "../checks/index.js";
import { sqliteRunner } from "../sqlite/index.js";
import type { Run } from "../sqlite/ledger.js";
import type { Storage } from "../sqlite/storage.js";
import {
  executionInputs,
  effectsFor,
  pendingEffects,
  facts,
  candidatePending,
} from "./execution.js";
import { isInside } from "./repository.js";
import { ownedRun } from "./store.js";
import { prelaunchWorkerHolds } from "./worker-recovery.js";
import type { Runtime, Context } from "./execution.js";
import { cleanIntegrated } from "./composition-git.js";
import {
  restoreBlockedQuestions,
  restoreStoppedOrdinaryRole,
  assign,
  reviewCandidate,
  fix,
} from "./composition-roles.js";
import {
  checkCandidate,
  recordCandidate,
  verify,
  finish,
} from "./composition-checks.js";
import {
  recoverRecordedTargetSync,
  restorableConflict,
  reviewSync,
} from "./composition-sync.js";

function trustedModule(path: string, store: Storage, repository: string) {
  const uid = process.getuid?.();
  if (
    !isAbsolute(path) ||
    path !== realpathSync(path) ||
    isInside(path, repository) ||
    isInside(path, store.home) ||
    isInside(path, `${store.home}-worktrees`) ||
    store.read((tx) =>
      tx.all<Worktree>("worktree").some((w) => isInside(path, w.path)),
    )
  )
    return false;
  const entry = lstatSync(path);
  if (!entry.isFile() || entry.uid !== uid || (entry.mode & 0o022) !== 0)
    return false;
  for (let parent = dirname(path); ; parent = dirname(parent)) {
    const directory = lstatSync(parent);
    if (
      !directory.isDirectory() ||
      (directory.uid !== uid && directory.uid !== 0) ||
      ((directory.mode & 0o022) !== 0 && (directory.mode & 0o1000) === 0)
    )
      return false;
    if (dirname(parent) === parent) return true;
  }
}

async function checkRuntimeImage(runtime: Runtime, profile: ApprovedProfile) {
  const directory = mkdtempSync(
    join(realpathSync(tmpdir()), "ai-runner-docker-preflight-"),
  );
  try {
    const docker = new DockerChecker(runtime, directory);
    return await docker.imageAvailable(
      profile.checker.imageId,
      performance.now() + 5_000,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const preflight = (reason: string) => new CliError("preflight", reason);

async function getRuntime(
  store: Storage,
  repository: string,
  profile: ApprovedProfile,
) {
  const path = process.env.AI_RUNNER_RUNTIME;
  if (!path)
    throw preflight(
      "Configure AI_RUNNER_RUNTIME with the trusted local runtime and approved checker harness.",
    );
  try {
    if (!trustedModule(path, store, repository))
      throw Error("unsafe runtime module");
    const { default: runtime } = (await import(pathToFileURL(path).href)) as {
      default: Runtime;
    };
    if (
      runtime.version !== profile.runtimeVersion ||
      typeof runtime.verifyBoundary !== "function" ||
      typeof runtime.readScopedCredential !== "function" ||
      typeof runtime.observeArtifactExit !== "function" ||
      harnessDigest(runtime.harness) !== profile.checker.digest ||
      !Object.values(profile.roles).every(
        ({ provider, client }) => provider === "openai" && client === "codex",
      ) ||
      Object.values(profile.consumers).some((count) => count > 32) ||
      profile.checks.some(
        (recipe) =>
          !runtime.harness.probes.some(
            (probe) =>
              probe.recipeId === recipe.recipeId &&
              probe.artifact === recipe.assertions[1].path &&
              probe.expectedArtifactDigest === recipe.assertions[1].digest,
          ),
      ) ||
      !(await runtime.verify(profile)) ||
      !(await checkRuntimeImage(runtime, profile))
    )
      throw Error("unverified local configuration");
    return runtime;
  } catch {
    throw preflight(
      "The configured role runtime, containment or offline checker does not match the approved profile.",
    );
  }
}

function manualCommand(request: Request) {
  if (request.operation === "execute") return undefined;
  return {
    operation: request.operation as ManualStep,
    ...(request.args[1] !== undefined ? { cardId: request.args[1] } : {}),
  };
}

async function admitForeground(
  request: Request,
  store: Storage,
  run: Run,
  ref: string,
) {
  const scope = [run.state.runId, ref];
  const previous = store.read((tx) => tx.get("foreground-start", scope));
  if (
    request.operation === "execute" &&
    (request.flags.resume === true) !== (previous !== null)
  )
    throw new CliError(
      "conflict",
      previous === null
        ? "Start this approved run with execute --live first."
        : "This run has been started. Supply --resume with --live to continue.",
    );
  if (previous !== null || !["execute", "assign"].includes(request.operation))
    return;
  const admitted = await withLocalRun(
    store.home,
    run.state.runId,
    (_ports, epoch) =>
      writeRun(store, epoch, run.state.runId, (tx) => {
        tx.expect("run", [run.state.runId], run);
        tx.insert("foreground-start", scope, { at: new Date().toISOString() });
      }),
  );
  if (admitted.kind !== "completed" || admitted.value !== "recorded")
    throw new CliError(
      "conflict",
      "The run changed before its foreground start could be recorded.",
    );
}

function deliveryTelemetry(
  options: Parameters<typeof createLocalTelemetry>[0],
): BoundaryTelemetry {
  try {
    return createLocalTelemetry(options);
  } catch {
    return {
      async observe(_boundary, _identity, operation) {
        return operation();
      },
    };
  }
}

export async function executeDelivery(
  request: Request,
  store: Storage,
  run: Run,
  operator: string,
) {
  confirmation(request);
  const ref = required(request, "ref");
  const pending =
    request.operation === "execute" && request.flags.resume === true
      ? effectsFor(store, run).filter(
          ({ reservation, state }) =>
            reservation.target.kind === "sync" &&
            state !== "verified-absent" &&
            store.read((tx) =>
              tx.get("sync-head-by-effect", [reservation.id]),
            ) === null,
        )
      : [];
  const stoppedSync =
    pending.length === 1 &&
    store.read(
      (tx) =>
        tx.get("sync-ref-writer-exited", [pending[0]!.reservation.id]) !== null,
    )
      ? pending[0]!.reservation
      : null;
  const { active } = executionInputs(
    store,
    run,
    operator,
    ref,
    stoppedSync !== null,
    true,
  );
  if (request.flags.receipt !== undefined && request.operation !== "accept")
    throw new CliError(
      "untrusted-evidence",
      "Read trusted receipts with evidence. This operation creates its own evidence.",
    );
  if (
    ["check", "review", "verify", "fix"].includes(request.operation) &&
    request.flags.live !== true
  )
    throw new CliError(
      "usage",
      "Supply --live to initiate the trusted operation.",
      2,
    );
  const runtime = await getRuntime(store, run.state.repository, active.profile);
  await admitForeground(request, store, run, ref);
  const controller = new AbortController();
  const terminate = () => controller.abort();
  process.once("SIGINT", terminate);
  process.once("SIGTERM", terminate);
  const handler = new URL(
    "../../interfaces/application/delivery-subscriber.js",
    import.meta.url,
  );
  const correlation = Buffer.from(digest(active.approval!.proofId), "hex");
  const signals = {
    key: correlation,
    log: join(store.home, `foreground-${run.state.runId}.log.jsonl`),
    metric: {
      file: join(store.home, `foreground-${run.state.runId}.metric.jsonl`),
    },
    span: {
      file: join(store.home, `foreground-${run.state.runId}.span.jsonl`),
    },
  };
  const supervisor = startLocalSupervisor({
    home: store.home,
    runId: run.state.runId,
    planRef: ref,
    groups: Object.fromEntries(
      consumer.options.map((name) => [
        name,
        {
          count: active.profile.consumers[name],
          handler,
          replay: "transactional",
        },
      ]),
    ),
    pollMs: 25,
    effectTimeoutMs: 5_000,
    stopGraceMs: 1_000,
    maxAttempts: Math.min(active.profile.limits.notificationAttempts, 100),
    keepOpen: true,
    telemetry: signals,
  });
  if (supervisor.kind !== "started") {
    process.removeListener("SIGINT", terminate);
    process.removeListener("SIGTERM", terminate);
    throw new CliError(
      "conflict",
      `Foreground custody denied (${supervisor.reason}).`,
    );
  }
  const telemetry = deliveryTelemetry(signals);
  let result: Awaited<ReturnType<typeof deliver>>;
  try {
    const context = {
      store,
      run: () => ownedRun(store, run.state.runId, operator),
      ports: sqliteRunner(store).run(supervisor.epoch),
      epoch: supervisor.epoch,
      operator,
      runtime,
      ref,
      signal: controller.signal,
      telemetry,
    };
    const recovery =
      stoppedSync && (await recoverRecordedTargetSync(context, stoppedSync));
    if (recovery && recovery.kind !== "advanced") {
      result = recovery;
    } else {
      if (request.flags.resume === true) {
        await restoreStoppedOrdinaryRole(context);
        await restoreBlockedQuestions(context);
      }
      result = await telemetry.observe(
        "command",
        { runId: run.state.runId },
        () =>
          deliver(
            application(context, request),
            controller.signal,
            manualCommand(request),
          ),
      );
      if (!controller.signal.aborted && context.run().phase !== "accepted") {
        await drainPending(context, controller.signal);
        await cleanIntegrated(context, controller.signal);
      }
    }
  } finally {
    process.removeListener("SIGINT", terminate);
    process.removeListener("SIGTERM", terminate);
    await supervisor.stop(supervisor.epoch);
    await telemetry.close?.().catch(() => undefined);
  }
  const stopped = await supervisor.finished;
  if (stopped.kind !== "checkpointed")
    throw new CliError(
      "recovery-required",
      "The foreground could not verify its final custody checkpoint.",
    );
  return result;
}

const wait = (reason: string): DeliveryStep => ({ kind: "wait", reason });

function selection(f: ReturnType<typeof facts>) {
  const schedule = f.scopeSchedule;
  if (!schedule) return { kind: "waiting" as const };
  return selectWork({
    ...schedule,
    workerEffects: [...schedule.workerEffects],
    corrections: [...schedule.corrections],
    cards: f.active.plan.cards.map((card) => ({
      id: card.id,
      dependsOn: [...card.dependsOn],
      definesContract: card.definesContract ?? false,
      editConflicts: [...(card.editConflicts ?? [])],
      active: schedule.workerEffects.some(
        (effect) => effect.cardId === card.id,
      ),
      blocked: schedule.blockedCards.includes(card.id),
      recorded: f.chain.some((link) => link.cardId === card.id),
    })),
  });
}

async function drainPending(c: Context, signal: AbortSignal) {
  const limit = performance.now() + 10_000;
  const pending = () => {
    const profile = c.run().state.history.at(-1)?.profile;
    return consumer.options.some(
      (group) =>
        profile?.consumers[group] &&
        c.ports.outbox
          .pending(group)
          .some(
            (event) => event.runId === c.epoch.runId && event.planRef === c.ref,
          ),
    );
  };
  while (pending() && !signal.aborted && performance.now() < limit)
    await delay(25, undefined, { signal }).catch(() => undefined);
}

function nextStep(c: Context): DeliveryStep {
  const f = facts(c);
  const effects = pendingEffects(c.store, f.run);
  if (
    f.pendingCommit ||
    f.activeHolds.checker ||
    effects.some(({ reservation }) => !restorableConflict(c, reservation)) ||
    (f.activeHolds.role !== "none" && !effects.length)
  )
    return wait("reconciliation-required");
  if (effects.length) return { kind: "check" };
  if (f.run.phase === "accepted") return wait("accepted");
  if (
    (f.run.phase === "ready" || f.run.phase === "verified") &&
    !f.synced &&
    f.active.profile.sync.policy === "merge-pinned-main"
  ) {
    const target = c.store.read((tx) => ({
      pin: tx.get<TargetPin>("target-pin", f.scope),
      candidate: tx.get("sync-candidate", f.scope),
    }));
    if (
      target.candidate ||
      f.git.mainTip !== (target.pin?.mainTip ?? f.active.profile.target.mainTip)
    )
      return { kind: "check" };
  }
  if (f.run.phase === "ready") return wait("human-acceptance");
  if (f.run.phase === "paused") return wait("owner-decision");
  if (f.run.phase === "verified") return { kind: "ready" };
  if (
    f.run.phase === "reviewed" &&
    c.store.read((tx) => tx.get("sync-candidate", f.scope))
  )
    return { kind: f.synced ? "verify" : "record" };
  if (f.run.phase === "reviewed")
    return readSubject(
      c.ports.ordinary.port,
      f.owner.runId,
      f.owner.planRef,
      "reviewed",
    )?.cardId
      ? { kind: "record" }
      : { kind: "verify" };
  if (f.run.phase === "checked") return { kind: "review" };
  const candidate = candidatePending(c, f);
  const subject = c.ports.ordinary.port.ordinaryRun(f.owner)?.subject;
  if (
    f.run.phase === "checking" ||
    (candidate &&
      (f.run.phase === "implementing" ||
        candidate.worktree.attemptId !== subject?.origin?.attemptId))
  )
    return { kind: "check" };
  const selected = selection(f);
  if (selected.kind === "verify") return { kind: "check" };
  if (selected.kind === "claim")
    return {
      kind: f.scopeSchedule?.corrections.includes(selected.cardId)
        ? "fix"
        : "assign",
      cardId: selected.cardId,
    };
  if (selected.kind === "rejected") {
    const [hold] = c.store.read((tx) => prelaunchWorkerHolds(tx, f.run));
    if (hold) return wait(hold.reason);
  }
  return wait(selected.kind);
}

function application(c: Context, request: Request): DeliveryApplication {
  return {
    next: () => nextStep(c),
    async apply(step, signal) {
      switch (step.kind) {
        case "assign":
          return assign(c, step.cardId, signal);
        case "check":
          return checkCandidate(c, signal);
        case "review": {
          const { scope } = facts(c);
          return c.store.read((tx) => tx.get("sync-candidate", scope))
            ? reviewSync(c, signal)
            : reviewCandidate(c, signal);
        }
        case "record":
          return recordCandidate(c);
        case "verify":
          return verify(c);
        case "ready":
        case "accept":
          return finish(c, step.kind, request);
        case "fix":
          return fix(c, step.cardId, signal);
      }
    },
  };
}
