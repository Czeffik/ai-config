import { comparisonPrices, saveComparisonPrices } from "./comparison-prices.js";
import { budgetStatus } from "../../domain/delivery/limits.js";
import { consumer } from "../../interfaces/workers/protocol.js";
import type { DeliveryIntent } from "../../domain/coordination/delivery.js";
import type { RoleCompletionIntent } from "../../domain/coordination/roles.js";
import type { Blocker } from "../../domain/delivery/blocker.js";
import type { ConflictOwnerHold } from "../../domain/conflicts/owner-hold.js";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  CliError,
  confirmation,
  required,
  runCli,
  runId,
  type Request,
} from "../../interfaces/cli/cli.js";
import { checkpointText } from "../../interfaces/cli/checkpoint.js";
import { sqliteRunner } from "../sqlite/index.js";
import { runOwner, type Reader, type Run } from "../sqlite/ledger.js";
import {
  approveExecutionBaseline,
  readEffects,
  executionAnswerHead,
  prepareExecution,
} from "./execution.js";
import { modelPreview } from "./models.js";
import { answerExecution, currentPlan, planCommand } from "./planning.js";
import {
  isInside,
  normalizedHome,
  observeRepository,
  repositoryPath,
} from "./repository.js";
import {
  localOperator,
  openCliStore,
  ownedRun,
  readOwnedRun,
  storeHome,
} from "./store.js";
import { executeDelivery } from "./composition.js";
import {
  captureDeliveryReport,
  compareDeliveryReports,
  currentReviewFindings,
  deliveryReport,
  localReviewEvidence,
  exportDeliveryReport,
  importUsage,
} from "./composition-reports.js";
import { reconcile } from "./reconcile.js";
import { roleArtifactHolds } from "./composition-artifacts.js";
import { prelaunchWorkerHolds, workerHoldText } from "./worker-recovery.js";

async function jsonInput() {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    length += chunk.length;
    if (length > 1024 * 1024)
      throw new CliError("usage", "Plan JSON must fit within 1 MiB.", 2);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new CliError(
      "usage",
      "Supply a valid plan JSON document on stdin.",
      2,
    );
  }
}

type RunEvent = Readonly<{
  id: string;
  kind: string;
  runId: string;
  planRef: string;
  evidence: unknown;
}>;

function checkpoint(tx: Reader, run: Run, walkthrough = false) {
  const owner = runOwner(run);
  const plan = run.state.history.at(-1);
  const scope = [owner.runId, owner.planRef];
  const head = tx.get<string>("execution-head", scope) ?? run.state.head;
  const proof = {
    head,
    findings: walkthrough ? currentReviewFindings(tx, run, head) : [],
    workerHolds: walkthrough ? prelaunchWorkerHolds(tx, run) : [],
    roleArtifactHolds: walkthrough ? roleArtifactHolds(tx, [owner.runId]) : [],
    taskHold: tx.get<ConflictOwnerHold>("conflict-owner-hold", scope),
    deliveries: consumer.options.flatMap((group) => {
      const enabled =
        !!plan?.profile.consumers[group] &&
        tx.get<boolean>("consumer-enabled", [owner.runId, group]) !== false;
      return tx
        .all<{ event: RoleCompletionIntent["event"] }>("delivery-obligation", [
          group,
        ])
        .filter(
          ({ event }) =>
            event.runId === owner.runId && event.planRef === owner.planRef,
        )
        .map(({ event }) => {
          const row = tx.get<DeliveryIntent["next"]>("delivery-row", [
            event.id,
            group,
          ]);
          return {
            consumer: group,
            eventId: event.id,
            attemptId: event.attemptId,
            status: row?.status ?? "pending",
            generation: row?.generation ?? 0,
            enabled,
          };
        });
    }),
    handoff: tx.get<{ currentId: string | null; readyId: string | null }>(
      "verification-position",
      scope,
    ),
    questions: tx
      .all<Blocker>("role-blocker")
      .filter(
        ({ result }) =>
          result.runId === owner.runId && result.planRef === owner.planRef,
      )
      .map(({ result }) => result),
  };
  const effects = readEffects(tx, run).map(({ reservation, state }) => ({
    id: reservation.id,
    target: reservation.target.kind,
    state,
  }));
  const remainingRisk = [];
  if (walkthrough) {
    remainingRisk.push(...proof.workerHolds.map(workerHoldText));
    for (const hold of proof.roleArtifactHolds)
      remainingRisk.push(
        `Private artifacts for attempt ${hold.attemptId} need inspection (${hold.reasons.join(", ")}).`,
      );
    if (proof.findings.length)
      remainingRisk.push(
        proof.findings.some(({ priority }) => priority !== "nice-to-have")
          ? "Review findings require a decision or a verified correction."
          : "Review advisories remain on the recorded evidence.",
      );
    if (
      effects.some(({ state }) =>
        ["reserved", "executing", "uncertain"].includes(state),
      )
    )
      remainingRisk.push(
        "Unsettled effects require inspection before delivery can continue.",
      );
    if (proof.taskHold)
      remainingRisk.push("Target synchronization requires an owner decision.");
    if (run.phase === "paused" && !remainingRisk.length)
      remainingRisk.push("The run is paused for an owner decision.");
  }
  return {
    kind: "checkpoint",
    storeVersion: 1,
    cliVersion: 2,
    runId: owner.runId,
    repository: owner.repository,
    owner: run.state.owner,
    planRef: plan?.ref ?? null,
    revision: run.state.revision,
    planStatus: plan?.status ?? null,
    phase: run.phase,
    head: proof.head,
    ...(walkthrough ? { findings: proof.findings, remainingRisk } : {}),
    ...(proof.workerHolds.length ? { workerHolds: proof.workerHolds } : {}),
    ...(proof.roleArtifactHolds.length
      ? { roleArtifactHolds: proof.roleArtifactHolds }
      : {}),
    activeSupervisor: tx.get("supervisor", [owner.runId]) !== null,
    sessionsStarted: run.sessionsStarted,
    spentUsd: run.spentUsd,
    executionLimits: plan
      ? {
          budget: budgetStatus(run.spentUsd, plan.profile.limits.budgetUsd),
          budgetUsd: plan.profile.limits.budgetUsd,
          sessionLimit: plan.profile.limits.sessions,
          sessionsRemaining: Math.max(
            0,
            plan.profile.limits.sessions - run.sessionsStarted,
          ),
        }
      : null,
    verificationReceipt: proof.handoff?.currentId ?? null,
    readyReceipt: proof.handoff?.readyId ?? null,
    taskHold: proof.taskHold,
    deliveries: proof.deliveries,
    questions: [
      ...run.state.questions.filter((q) => !q.answer),
      ...tx
        .all<{ id: string; generation: number; answer: unknown }>(
          "execution-question",
          scope,
        )
        .filter((q) => !q.answer)
        .map((q) => {
          const result = proof.questions.find(
            (item) =>
              item.questionId === q.id && item.generation === q.generation,
          );
          return result
            ? {
                ...q,
                consequence: result.consequence,
                recommendation: result.recommendation,
              }
            : q;
        }),
    ],
    effects,
    history: run.state.history.map(({ ref, revision, status, head }) => ({
      ref,
      revision,
      status,
      head,
    })),
    eventCount: tx.all("event", [owner.runId]).length,
  };
}

async function execute(request: Request) {
  const { operation, args, flags } = request;
  if (operation === "models")
    return modelPreview(args[0]!, required(request, "provider"));
  if (operation === "local" && flags.preview === true) {
    if (flags.repo !== undefined && typeof flags.home === "string")
      normalizedHome(flags.home);
    const { previewLocalExperiment } = await import("./local.js");
    return previewLocalExperiment(request);
  }
  const operator = localOperator();
  if (operation === "task") {
    const { projectCommand } = await import("./project.js");
    return projectCommand(request);
  }
  if (operation === "identity")
    return {
      data: { kind: "local-operator", operator },
      text: `${operator}\n`,
    };
  const path = normalizedHome(
    typeof flags.home === "string"
      ? flags.home
      : join(homedir(), ".ai-runner-v2"),
  );
  if (operation === "start") confirmation(request);
  const { home, exists } = storeHome(path, operation === "start");
  if (operation === "local-status") {
    const { localStatus } = await import("./local-feature-inspection.js");
    return localStatus(home, args[0]);
  }
  if (operation === "local-integrate") {
    const { integrateFeature } = await import("./local-feature-integration.js");
    const { integrationTerminal } =
      await import("../../interfaces/cli/local-feature-integration.js");
    return integrateFeature(home, args[0]!, integrationTerminal());
  }
  if (operation === "local-recover") {
    const { recoverFeature } = await import("./local-feature-recovery.js");
    return recoverFeature(home, args[0]!);
  }
  if (operation === "local-resume") confirmation(request);
  if (operation === "local" || operation === "local-resume") {
    const { localExperiment } = await import("./local.js");
    return localExperiment(request, home, exists);
  }
  if (operation === "start") {
    const id = runId(args[0]!);
    const repository = repositoryPath(required(request, "repo"));
    if (isInside(home, repository) || isInside(repository, home))
      throw new CliError(
        "store",
        "Keep the private store outside and separate from the Git checkout.",
      );
    const { head } = observeRepository(repository);
    using store = openCliStore(home, exists ? "existing" : "create");
    const state = {
      runId: id,
      repository,
      head,
      owner: operator,
      revision: 0,
      history: [],
      questions: [],
    };
    if (sqliteRunner(store).registerRun(state) !== "recorded")
      throw new CliError(
        "conflict",
        "This run ID already exists. Use status or choose a new ID.",
      );
    const data = store.inspect((tx) =>
      checkpoint(tx, readOwnedRun(tx, id, operator)),
    );
    return { data, text: checkpointText(data) };
  }
  if (!exists) {
    if (operation === "list") return { data: { kind: "runs", runs: [] } };
    throw new CliError(
      "not-found",
      "No TypeScript store exists here. Use the same --home used to start the run.",
    );
  }
  const writable =
    [
      "refresh-prices",
      "import-prices",
      "save-plan",
      "plan-review",
      "approve",
      "ask",
      "decide",
      "replan",
      "resolve-question",
      "approve-baseline",
    ].includes(operation) ||
    (operation === "reconcile" && flags.inspect !== true) ||
    flags.live === true ||
    ["record", "ready", "accept", "import-usage"].includes(operation);
  if (writable) confirmation(request);
  using store = openCliStore(home, writable ? "existing" : "read-only");
  if (operation === "prices")
    return {
      data: {
        kind: "comparison-prices",
        snapshots: store.inspect(comparisonPrices),
      },
    };
  if (operation === "refresh-prices" || operation === "import-prices")
    return { data: await saveComparisonPrices(request, store) };
  if (operation === "backup") {
    confirmation(request);
    const destination = normalizedHome(required(request, "to"));
    try {
      await store.backup(destination);
    } catch {
      throw new CliError(
        "store",
        "Backup failed. Supply a new directory on a supported local filesystem outside any Git checkout.",
      );
    }
    return { data: { kind: "backed-up", destination } };
  }
  if (operation === "list") {
    const runs = store.inspect((tx) =>
      tx
        .all<Run>("run")
        .filter((run) => run.state.owner === operator)
        .map((run) => checkpoint(tx, run)),
    );
    return { data: { kind: "runs", runs } };
  }
  const id = runId(args[0]!);
  switch (operation) {
    case "status":
    case "resume": {
      const data = store.inspect((tx) =>
        checkpoint(tx, readOwnedRun(tx, id, operator), true),
      );
      return { data, text: checkpointText(data) };
    }
    case "compare": {
      const { runs, reports } = store.inspect((tx) => {
        const first = readOwnedRun(tx, id, operator);
        const other = readOwnedRun(tx, runId(args[1]!), operator);
        if (id === other.state.runId)
          throw new CliError("usage", "Select two different run IDs.", 2);
        return {
          runs: [checkpoint(tx, first), checkpoint(tx, other)],
          reports: [
            captureDeliveryReport(tx, first),
            captureDeliveryReport(tx, other),
          ],
        };
      });
      return {
        data: {
          kind: "comparison",
          runs,
          inventory: await compareDeliveryReports(store.home, reports),
        },
      };
    }
    case "report": {
      const { data, report } = store.inspect((tx) => {
        const run = readOwnedRun(tx, id, operator);
        return {
          data: checkpoint(tx, run),
          report: captureDeliveryReport(tx, run),
        };
      });
      return {
        data: {
          ...data,
          kind: "report",
          ...(await deliveryReport(store.home, report, request)),
        },
      };
    }
    case "export":
      return { data: await exportDeliveryReport(request, store, id, operator) };
  }
  const run = ownedRun(store, id, operator);
  const deliver = async () => {
    const result = await executeDelivery(request, store, run, operator);
    if (operation !== "execute") return { data: result };
    const { checkpointData, report } = store.inspect((tx) => {
      const updated = readOwnedRun(tx, id, operator);
      const handoff = updated.phase === "ready" || updated.phase === "paused";
      return {
        checkpointData: checkpoint(tx, updated, true),
        report: handoff ? captureDeliveryReport(tx, updated) : null,
      };
    });
    const data = {
      ...checkpointData,
      delivery: result,
      ...(report ? await deliveryReport(store.home, report) : null),
    };
    return report ||
      checkpointData.workerHolds?.length ||
      checkpointData.roleArtifactHolds?.length
      ? { data, text: checkpointText(data) }
      : { data };
  };
  switch (operation) {
    case "plan": {
      const active = currentPlan(run);
      const card =
        args[1] === undefined
          ? undefined
          : active.plan.cards.find(({ id: cardId }) => cardId === args[1]);
      if (args[1] !== undefined && !card)
        throw new CliError(
          "not-found",
          "No card matches that exact ID in the current plan.",
        );
      return {
        data: card
          ? { runId: id, planRef: active.ref, card }
          : { runId: id, planRef: active.ref, ...active },
      };
    }
    case "evidence": {
      const events = store.read((tx) => tx.all<RunEvent>("event", [id]));
      const event = events.find((item) => item.id === args[1]);
      if (event) return { data: event };
      const record = store.read((tx) => {
        const review = localReviewEvidence(tx, run, args[1]!);
        if (review) return review;
        for (const collection of [
          "check-receipt",
          "code-review",
          "integration",
          "ordinary-verification",
          "synced-verification",
        ]) {
          const item = tx.get<Record<string, unknown>>(collection, [args[1]!]);
          const target =
            item &&
            ((item.verification ?? item.link ?? item) as {
              runId?: string;
            } | null);
          if (target?.runId === id) return { kind: collection, receipt: item };
        }
        return null;
      });
      if (record) return { data: record };
      const review = run.state.history.find(
        (plan) => plan.review?.receiptId === args[1],
      );
      if (!review)
        throw new CliError(
          "not-found",
          "No recorded evidence matches that exact ID for this run.",
        );
      return {
        data: { runId: id, planRef: review.ref, review: review.review },
      };
    }
    case "save-plan":
    case "plan-review":
    case "approve":
    case "ask":
    case "decide":
    case "replan":
      return await planCommand(
        request,
        operation,
        store,
        run,
        operator,
        jsonInput,
      );
    case "approve-baseline":
      return {
        data: await approveExecutionBaseline(request, store, run, operator),
      };
    case "resolve-question":
      return await answerExecution(
        request,
        store,
        run,
        operator,
        (current, ref) => executionAnswerHead(store, current, operator, ref),
      );
    case "execute":
    case "assign":
      if (flags.live !== true || flags.preview === true)
        return prepareExecution(request, store, run, operator);
      return await deliver();
    case "reconcile":
      return await reconcile(request, store, run, operator);
    case "check":
    case "review":
    case "record":
    case "verify":
    case "ready":
    case "accept":
    case "fix":
      return await deliver();
    case "import-usage":
      return { data: await importUsage(request, store, run, operator) };
    default:
      throw new CliError(
        "usage",
        "Run --help for the available operations.",
        2,
      );
  }
}

process.exitCode = await runCli(process.argv.slice(2), execute, {
  output: (message) => {
    process.stdout.write(message);
  },
  error: (message) => {
    process.stderr.write(message);
  },
});
