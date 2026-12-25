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
import { currentRun, runOwner, type Run } from "../sqlite/ledger.js";
import type { Storage } from "../sqlite/storage.js";
import {
  effectsFor,
  executionInputs,
  pendingEffect,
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
  activeSupervisor,
  localOperator,
  openCliStore,
  ownedRun,
  storeHome,
} from "./store.js";
import { reconcile } from "./reconcile.js";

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

function checkpoint(store: Storage, run: Run) {
  const owner = runOwner(run);
  const plan = run.state.history.at(-1);
  const scope = [owner.runId, owner.planRef];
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
    head:
      store.read((tx) => tx.get<string>("execution-head", scope)) ??
      run.state.head,
    activeSupervisor: activeSupervisor(store, owner.runId),
    sessionsStarted: run.sessionsStarted,
    spentUsd: run.spentUsd,
    questions: [
      ...run.state.questions.filter((q) => !q.answer),
      ...store
        .read((tx) =>
          tx.all<{ id: string; generation: number; answer: unknown }>(
            "execution-question",
            scope,
          ),
        )
        .filter((q) => !q.answer),
    ],
    effects: effectsFor(store, run).map(({ reservation, state }) => ({
      id: reservation.id,
      target: reservation.target.kind,
      state,
    })),
    history: run.state.history.map(({ ref, revision, status, head }) => ({
      ref,
      revision,
      status,
      head,
    })),
    eventCount: store.read((tx) => tx.all("event", [owner.runId])).length,
  };
}

async function execute(request: Request) {
  const { operation, args, flags } = request;
  if (operation === "models")
    return modelPreview(args[0]!, required(request, "provider"));
  const operator = localOperator();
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
    const data = checkpoint(
      store,
      store.read((tx) => currentRun(tx, id))!,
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
      "save-plan",
      "plan-review",
      "approve",
      "ask",
      "decide",
      "replan",
      "resolve-question",
    ].includes(operation) ||
    (operation === "reconcile" && flags.inspect !== true);
  if (writable) confirmation(request);
  using store = openCliStore(home, writable ? "existing" : "read-only");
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
    const runs = store
      .read((tx) => tx.all<Run>("run"))
      .filter((run) => run.state.owner === operator);
    return {
      data: { kind: "runs", runs: runs.map((run) => checkpoint(store, run)) },
    };
  }
  const id = runId(args[0]!);
  const run = ownedRun(store, id, operator);
  switch (operation) {
    case "status":
    case "resume": {
      const data = checkpoint(store, run);
      return { data, text: checkpointText(data) };
    }
    case "compare": {
      const other = ownedRun(store, runId(args[1]!), operator);
      if (id === other.state.runId)
        throw new CliError("usage", "Select two different run IDs.", 2);
      return {
        data: {
          kind: "comparison",
          runs: [checkpoint(store, run), checkpoint(store, other)],
        },
      };
    }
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
    case "resolve-question": {
      const ref = required(request, "ref");
      executionInputs(store, run, operator, ref);
      return await answerExecution(
        request,
        store,
        run,
        operator,
        () => executionInputs(store, run, operator, ref).expected,
      );
    }
    case "execute":
    case "assign":
      return prepareExecution(request, store, run, operator);
    case "reconcile":
      return await reconcile(request, store, run, operator);
    case "report":
      return {
        data: {
          ...checkpoint(store, run),
          kind: "report",
          executionSpendUsd: run.spentUsd,
          teamTotalUsd: null,
        },
      };
    case "check":
    case "review":
    case "record":
    case "verify":
    case "ready":
    case "accept":
    case "fix":
    case "import-usage":
      confirmation(request);
      executionInputs(store, run, operator, required(request, "ref"));
      throw pendingEffect();
    case "export":
      confirmation(request);
      throw pendingEffect();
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
