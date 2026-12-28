import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempDisposableSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  analysis,
  author,
  blockingReview,
  cleanReview,
  draft,
  failing,
  fixedMissingOrder,
  implementation,
  initialFiles,
  localFixture,
  passing,
  plan,
  resolvedMissingOrder,
  tests,
} from "../../unit/local-fixture.ts";

import acceptance from "../local-context-acceptance.json" with { type: "json" };

const [
  distribution,
  repo,
  task,
  layout,
  explicit,
  scenario,
  contextConfig,
  settings,
  recordingDirectory,
] = process.argv.slice(2);
const dist = join(distribution, "ai-runner/dist");
const load = (path) => import(pathToFileURL(join(dist, path)).href);
// Expose the late stages and their budget wrapper only in this test process.
// They exercise the real policy with in-memory ports outside the approval flow.
const domain = pathToFileURL(join(dist, "domain/local.js")).href;
const hook = registerHooks({
  load(url, context, next) {
    if (url !== domain) return next(url, context);
    return {
      format: "module",
      shortCircuit: true,
      source:
        readFileSync(new URL(url), "utf8") +
        "\nexport { checkRecipe, implement, newProgress, observeAttempts, reviewCode, reviewPlan };",
    };
  },
});
const {
  checkRecipe,
  implement,
  localJavaScope,
  newProgress,
  observeAttempts,
  reviewCode,
  reviewPlan,
} = await import(domain);
hook.deregister();
const { LocalBudget, resolveLocalLimits } = await load(
  "domain/local-budget.js",
);
const { filesRef } = await load("domain/local-review-history.js");
const { prepareLocalExperimentContext } = await load(
  "infrastructure/config/local-context.js",
);
const { prepareLocalContextRequest } = await load("domain/local-context.js");
const { hash } = await load("infrastructure/config/repository.js");
const { localContextOptions } = await load("interfaces/cli/local.js");
const { executeLocalExperiment, startLocalExperimentRecording } = await load(
  "infrastructure/config/local.js",
);
const { captureLocalHistory, runLocalWorkflow } = await load(
  "infrastructure/config/local-history.js",
);
const { localWorkspace } = await load(
  "infrastructure/config/local-workspace.js",
);
const { privateReports } = await load("infrastructure/review-history/store.js");
const { startJournal, policyJournal } = await load(
  "domain/review/history/local-observations.js",
);
const { openLocalHistory } = await load("domain/review/history/workflow.js");
const { historyLimits } = await load("domain/review/history/bounds.js");

const received = [];
const original = [];
const failures = [];
const projectionFields = [
  "attempt",
  "policyDigest",
  "variantDigest",
  "projectionDigest",
  "instructionBytes",
  "templateBytes",
  "promptBytes",
  "actualModel",
  "actualEffort",
];

function measureDispatch(directory, context, { ask, read }) {
  const stopped = "Stopped at the dispatch measurement boundary.";
  let transport;
  const { calls, launchRole } = startLocalExperimentRecording(
    directory,
    context,
    [],
    read,
    (requested, prompt, schema) => {
      assert.equal(transport, undefined, "Expected one transport request");
      transport = { requested, prompt, schema };
      return { kind: "not-started", reason: stopped };
    },
  );

  return measured(async (request) => {
    transport = undefined;
    // A refused start stops its budget. Measure each request with a fresh
    // reservation, independently of the synthetic workflow responses.
    const budget = new LocalBudget(resolveLocalLimits(context.limits), () => 0);
    const attemptId = `${request.role}.${request.taskId}`;
    const boundary = budget.reserve(request.role, attemptId);
    assert.ok(boundary, "Expected a measurement reservation");
    const start = new Date().toISOString();
    const observation = await launchRole(request, boundary);
    const end = new Date().toISOString();
    assert.equal(budget.snapshot().reservation?.state, "provisional");
    budget.settle(observation);
    const call = calls.at(-1);
    assert.equal(observation.kind, "not-started");
    assert.equal(budget.snapshot().starts, 0);
    assert.equal(call.status, "not-started");
    assert.equal(call.start, null);
    assert.equal(call.sessionId, null);
    assert.equal(call.usage, null);
    assert.equal(call.recordingFailure, null);
    if (!transport) throw Error(call.reason ?? "No transport request");
    assert.equal(call.reason, stopped);
    assert.equal(call.attemptId, attemptId);

    // Production has verified the checkout before reaching transport. The
    // expected projection uses the same pinned inputs without another Git read.
    const submission = prepareLocalContextRequest(
      context.prepared,
      request,
      {
        observedHead: context.prepared.preview.projectHead,
        attempt: request.attempt,
        paths: request.scopePaths,
        templateBytes: request.templateBytes,
      },
      hash,
    );
    assert.equal(submission.kind, "ready", submission.reason);
    const metadata = Object.fromEntries(
      projectionFields.map((field) => [field, call[field]]),
    );
    for (const field of projectionFields)
      assert.equal(metadata[field], submission[field], field);
    assert.deepEqual(call.requested, transport.requested);
    const transmitted = {
      requested: transport.requested,
      request: {
        role: call.role,
        taskId: call.taskId,
        prompt: transport.prompt,
        schema: transport.schema,
      },
    };
    assert.deepEqual(transmitted, {
      requested: submission.requested,
      request: submission.request,
    });
    received.push({
      ...metadata,
      ...transmitted,
      sources: submission.sources,
      measurement: { start, end },
    });
    if (scenario === "frozen" && received.length === 1)
      writeFileSync(
        join(distribution, "rules/architecture.md"),
        "# Replaced source marker\n",
      );
    return ask(request);
  });
}

function measured(ask) {
  return async (request) => {
    original.push(request);
    try {
      return await ask(request);
    } catch (error) {
      failures.push(error.message);
      throw error;
    }
  };
}

function projectFiles() {
  const paths = readdirSync(repo, { recursive: true }).sort();
  const scope = localJavaScope(paths);
  return Object.fromEntries(
    paths
      .filter(scope.context)
      .map((path) => [path, readFileSync(join(repo, path), "utf8")]),
  );
}

function captureHistory(directory, workspace, context, image) {
  return captureLocalHistory(
    directory,
    workspace,
    image,
    {
      requested: (role) => ({
        model: context.settings[role].model,
        effort: context.settings[role].effort ?? null,
      }),
      usageKnown: () => null,
    },
    privateReports(directory),
    () => passing,
  );
}

// Preserve the observed baseline pin and modes while the later stage applies
// synthetic changes only to its in-memory workspace.
function observeCandidate(observed, read) {
  assert.equal(observed.kind, "observed", observed.reason);
  const baseline = new Map(observed.files.map((file) => [file.path, file]));
  return () => {
    const files = Object.entries(read()).map(([path, content]) => ({
      path,
      content,
      mode: baseline.get(path)?.mode ?? 0o644,
      tracked: baseline.has(path),
    }));
    const status = files
      .filter(({ path, content }) => baseline.get(path)?.content !== content)
      .map(({ path, tracked }) => ({
        path,
        code: tracked ? " M" : "??",
        expected: true,
      }));
    return { ...observed, files, status };
  };
}

function summarizeHistory(history) {
  const result = history.read();
  assert.equal(result.kind, "verified", result.reason);
  const { records, snapshots } = result.checkpoint;
  assert.deepEqual(result.checkpoint.pending, []);
  return {
    approvals: records
      .map(({ event }) => event)
      .filter(({ kind }) => kind === "approval-observed")
      .map(({ decision }) => decision),
    reviews: records
      .map(({ event }) => event)
      .filter(({ kind }) => kind === "policy-review")
      .map(({ phase, round }) => ({ phase, round })),
    snapshots: snapshots.map(({ ref }) => ref),
  };
}

let preparationFailure = null;
let context;
let image;
try {
  const options = localContextOptions({
    flags: {
      repo,
      task,
      context: explicit,
      ...(contextConfig ? { "context-config": contextConfig } : {}),
      ...(settings ? { settings } : {}),
    },
  });
  image = options.image;
  context = prepareLocalExperimentContext(options);
} catch (error) {
  preparationFailure = error.message;
}

let recordingFailure;
let beforeTransport;
let earlyOutcome = null;
let lateOutcome = null;
let presentedPlans = 0;
let earlyBatches = 0;
let earlyHistory;
let lateHistory;
let unprojectedPacketBytes;
if (context && recordingDirectory) {
  const fixture = localFixture([], { approve: false });
  const workspace = localWorkspace(repo, image);
  let recording;
  try {
    recording = startLocalExperimentRecording(
      recordingDirectory,
      context,
      [],
      workspace.read,
      (requested, prompt, schema) => {
        received.push({ requested, request: { prompt, schema } });
        beforeTransport = {
          manifest: readFileSync(
            join(recordingDirectory, "context.json"),
            "utf8",
          ),
          calls: readFileSync(join(recordingDirectory, "calls.json"), "utf8"),
          historyEvents: JSON.parse(
            readFileSync(
              join(recordingDirectory, "review-history.json"),
              "utf8",
            ),
          ).records.map(({ event }) => event.kind),
        };
        return {
          kind: "not-started",
          reason: "Stopped at the transport boundary.",
        };
      },
    );
  } catch (error) {
    recordingFailure = error.code;
  }
  if (recording) {
    const { calls, launchRole, contextManifestPath } = recording;
    const submit =
      scenario === "packet-limit"
        ? (request, boundary) => {
            const schema = { ...request.schema, description: "" };
            const promptBytes = Buffer.byteLength(request.prompt);
            const baseBytes =
              promptBytes + Buffer.byteLength(JSON.stringify(schema));
            schema.description = "0".repeat(historyLimits.packet - baseBytes);
            unprojectedPacketBytes =
              promptBytes + Buffer.byteLength(JSON.stringify(schema));
            return launchRole({ ...request, schema }, boundary);
          }
        : launchRole;
    const result = await executeLocalExperiment(
      {
        directory: recordingDirectory,
        repository: repo,
        task,
        image,
        baseline: passing,
        start: new Date().toISOString(),
        started: 0,
        nowMs: () => 0,
        team: context.settings,
        limits: context.limits,
        contextManifestPath,
      },
      workspace,
      { launchRole: submit, approve: fixture.ports.approve },
      calls,
    );
    earlyOutcome = result.data.outcome;
    if (fixture.plans.length || fixture.batches.length)
      throw Error("Unexpected edit or approval request");
  }
} else if (context) {
  const budgetOptions = { limits: context.limits, nowMs: () => 0 };
  const nested = layout === "wallet";
  const files = nested ? projectFiles() : initialFiles;
  const wallet = "src/main/java/desk/domain/Wallet.java";
  const newAdapter = "src/main/java/desk/infrastructure/NewWalletStore.java";
  const walletFlow = scenario === "wallet-cli-persistence";
  const reviewerOverride = scenario === "reviewer-override";
  const lateWithHistory =
    scenario === "measurement" || scenario === "frozen" || reviewerOverride;
  const [main, adapter, readme, taskFile] =
    acceptance.fixtures.wallet.fullScopePaths;
  let filesToEdit = [wallet, "src/test/java/SubmissionTests.java", "README.md"];
  let contextFiles = ["src/test/java/PublicChecks.java", "TASK.md"];
  if (scenario === "new-file") {
    filesToEdit = [newAdapter];
    contextFiles = [];
  } else if (walletFlow) {
    filesToEdit = [main, adapter, readme];
    contextFiles = [taskFile];
  }
  const candidate = nested
    ? {
        ...plan,
        goal: task,
        tasks: [{ ...plan.tasks[0], files: filesToEdit, contextFiles }],
      }
    : plan;

  if (scenario === "stale")
    execFileSync(process.env.AI_RUNNER_FIXTURE_SYSTEM_GIT, [
      "-C",
      repo,
      "commit",
      "--allow-empty",
      "-m",
      "New fixture HEAD",
    ]);

  if (scenario !== "new-file" && !walletFlow && !reviewerOverride) {
    const revised = {
      ...candidate,
      solution: "Use an index and check missing orders.",
    };
    const responses =
      scenario === "replan"
        ? [
            analysis,
            draft(candidate),
            blockingReview,
            draft(revised, { responses: [fixedMissingOrder] }),
            resolvedMissingOrder,
          ]
        : [analysis, draft(candidate), cleanReview];
    const fixture = localFixture(responses, { files, approve: false });
    using directory = mkdtempDisposableSync(
      join(realpathSync(tmpdir()), "dispatch-"),
    );
    const ask = measureDispatch(directory.path, context, fixture.ports);
    const workspace = localWorkspace(repo, image);
    const history = captureHistory(directory.path, workspace, context, image);
    earlyOutcome = await runLocalWorkflow(
      task,
      history,
      { ...fixture.ports, ask },
      budgetOptions,
    );
    earlyHistory = summarizeHistory(history);
    presentedPlans = fixture.plans.length;
    earlyBatches = fixture.batches.length;
  }

  if (lateWithHistory || scenario === "new-file" || walletFlow) {
    const change = filesToEdit[0];
    const input = nested
      ? [
          {
            ...author,
            summary: "Synthetic change",
            edits: [
              {
                path: change,
                content:
                  scenario === "new-file"
                    ? "final class NewWalletStore {}"
                    : files[change] + "\n",
              },
            ],
          },
        ]
      : [implementation, tests];
    const fix = nested
      ? {
          path: change,
          content:
            scenario === "new-file"
              ? "final class NewWalletStore { int counter; }"
              : files[change] + "\n\n",
        }
      : {
          path: "src/Orders.java",
          content: "class Orders { int lookup() { return 2; } }",
        };
    const review = nested
      ? {
          ...blockingReview,
          findings: [{ ...blockingReview.findings[0], location: change }],
        }
      : blockingReview;
    const planningSteps = lateWithHistory
      ? [draft(candidate), cleanReview]
      : [];
    const fixture = localFixture(
      [
        ...planningSteps,
        ...input,
        review,
        {
          ...author,
          responses: [fixedMissingOrder],
          summary: "Synthetic correction",
          edits: [fix],
        },
        resolvedMissingOrder,
      ],
      { files, checks: [failing, passing] },
    );
    using directory = mkdtempDisposableSync(
      join(realpathSync(tmpdir()), "dispatch-"),
    );
    const { read, apply, check, diff } = fixture.ports;
    const ask = measureDispatch(directory.path, context, fixture.ports);
    const budget = new LocalBudget(
      resolveLocalLimits(budgetOptions.limits),
      budgetOptions.nowMs,
    );
    const scope = localJavaScope(Object.keys(files));
    const baselineRef = await filesRef(files);
    const progress = { ...newProgress(), plan: candidate, budget };
    let history;
    if (planningSteps.length) {
      // Prepare and review a plan in an isolated journal. Anchor the test at
      // its code baseline, with no approval or report-publication port.
      const observed = localWorkspace(repo, image).historyObservation();
      history = captureHistory(
        directory.path,
        { historyObservation: observeCandidate(observed, read) },
        context,
        image,
      );
      const planning = startJournal(history.history, task, checkRecipe(scope));
      const reviewed = await reviewPlan(
        task,
        analysis.summary,
        files,
        scope,
        observeAttempts({ read, ask: fixture.ports.ask }, budget, planning),
        { ...newProgress(), budget, journal: planning },
        baselineRef,
      );
      assert.ok(reviewed.plan, reviewed.stopped);
      planning.beginCode(reviewed.plan);
      const checkpoint = history.read();
      assert.equal(checkpoint.kind, "verified", checkpoint.reason);
      const codeBase = checkpoint.checkpoint.snapshots.find(
        ({ ref }) => ref === planning.ref(),
      );
      assert.ok(codeBase, "Expected the code baseline snapshot");
      const codeHistory = openLocalHistory({
        ...history.history,
        initial: checkpoint.checkpoint.cursor,
      });
      progress.journal = policyJournal(
        history.history,
        codeHistory,
        codeBase,
        codeBase,
      );
    }
    budget.setReviewedTasks(candidate.tasks.length);
    const ports = observeAttempts(
      { read, apply, check, diff, ask },
      budget,
      progress.journal,
    );
    const { stopped, authors } = await implement(
      task,
      candidate,
      scope,
      ports,
      progress,
    );
    if (stopped) throw Error(stopped);
    lateOutcome = await reviewCode(
      task,
      candidate,
      files,
      scope,
      ports,
      progress,
      authors,
      baselineRef,
    );
    if (history) lateHistory = summarizeHistory(history);
    if (fixture.plans.length) throw Error("Unexpected approval");
  }
}

process.stdout.write(
  JSON.stringify({
    received,
    original,
    failures,
    preparationFailure,
    recordingFailure,
    beforeTransport,
    earlyOutcome: earlyOutcome?.kind,
    earlySummary: earlyOutcome?.summary,
    lateOutcome: lateOutcome?.kind,
    corrections: lateOutcome?.corrections.length,
    earlyHistory,
    lateHistory,
    unprojectedPacketBytes,
    presentedPlans,
    earlyBatches,
  }),
);
