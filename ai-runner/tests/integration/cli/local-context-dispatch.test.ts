import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vitest";
import type { Request, Role } from "../../../src/domain/local.js";
import { historyLimits } from "../../../src/domain/review/history/bounds.js";
import {
  localContextWorkspace,
  personalMarker,
} from "../../fixtures/cli/local-context.js";
import acceptance from "../../fixtures/local-context-acceptance.json" with { type: "json" };
import { initialFiles, requirement } from "../../unit/local-fixture.js";

// Synthetic prompts measured against the compiled workflow at a90eba9a.
const originalBytes = {
  orders: [838, 3169, 5430, 2958, 2970, 7817, 10305, 15474],
  wallet: [14440, 18329, 19901, 12076, 20177, 32889, 28392],
};
const originalTemplates = {
  orders: [419, 2813, 1681, 1713, 1713, 1579, 1758, 1579],
  wallet: [419, 3140, 1681, 1713, 1579, 1758, 1579],
};
const originalDigests = {
  orders: [
    "08ebdbe20a6536ad1e9f5883731ea320c09d74af62fa54f8a83dc2c6a291b4de",
    "c574512f3c0a16dae2352b2a716a146728f33c735e5a28cc957995146d0642af",
    "dbef06b8aa9fe3fbdb59cee168e0a70abb7d3695c9da8a6e4490ba9fccf00db5",
    "bfc884291eaceec63762fc063487d94c2eeee0c269847d994bf302bf712e9369",
    "2bc348165a227076edded9de59c888f07dc7fd89cf413d0eeaeec78043176fa2",
    "f08f63bc7fb4ad622d920bdf2b15f485674207118f9a3cc2f1524cab2b6a4459",
    "a6292e439485bf7fee202178879c9efc7313ed79b44df6a6840cbf438ab8b6e0",
    "8bc5e56767fb27a2a2d6caea446d48ad0e11fdae04d6bdf6b4691d9354599cba",
  ],
  wallet: [
    "eb947057448a8d235ec68fe0bf1fe128abc50591c62737919db40f9f998e1d13",
    "f0c8540df76c96312955e58d552922b5ae62b3ab92fb85a4023db5750e77fe1f",
    "5c98dc6414144a2b75c0458a36e73ccf3cc91af303c57bf46dc33ce758dac88f",
    "d27cc8a343bfc305721a0848b0b2edf1685a05d952249d2013bc82cecdb256b2",
    "e3aa2c9793da2bb8d0c2840686fe5892d8bec21879060e8f3f0b4cf4c642b216",
    "67ea15dca7bda123e29c4d861476cfa09226cb9a303f521bac45a2ec58f9b25e",
    "dba508b596419bbd7f3cad94a7972301d4a60a3f5851a01a5fa1208c9679b7ca",
  ],
};
const layouts = ["orders", "wallet"] as const;
const modes = ["baseline", "team"] as const;
const sha256 = (text: Buffer) =>
  "sha256:" + createHash("sha256").update(text).digest("hex");

function baselineDigest(prompt: Buffer, snapshots: readonly string[]) {
  const text = prompt.toString();
  const separator = text.indexOf("\n\n");
  const payload = JSON.parse(text.slice(separator + 2));
  if (!payload.history) return sha256(prompt);

  // The checkpoint identity is fresh on every run. Compare the prompt with
  // only its three verified history references replaced by equal-width values.
  const historyStart = text.indexOf('\n  "history": {', separator);
  expect(historyStart).toBeGreaterThan(separator);
  const historyEnd = text.indexOf("\n  }", historyStart);
  expect(historyEnd).toBeGreaterThan(historyStart);
  let history = text.slice(historyStart, historyEnd);
  const refs = ["baselineRef", "previousRef", "candidateRef"] as const;
  for (const [index, ref] of refs.entries()) {
    const value = payload.history[ref];
    expect(value).toMatch(/^sha256:[a-f0-9]{64}$/u);
    expect(snapshots).toContain(value);
    const line = `\n    "${ref}": "${value}"`;
    expect(history).toContain(line);
    history = history.replace(
      line,
      `\n    "${ref}": "sha256:${String(index + 1).repeat(64)}"`,
    );
  }
  const normalized = Buffer.from(
    text.slice(0, historyStart) + history + text.slice(historyEnd),
  );
  expect(normalized.length).toBe(prompt.length);
  return sha256(normalized);
}

function workspace(
  context: TestContext,
  layout: (typeof layouts)[number],
  files: Readonly<Record<string, string>> = {},
) {
  const fixture = localContextWorkspace(
    layout,
    layout === "orders" ? requirement : "Charge and refund prepaid purchases",
    layout === "orders" ? { ...initialFiles, ...files } : files,
  );
  context.onTestFinished(fixture.dispose);
  return fixture;
}

// A real preview and a separate dispatch share one eight-second case budget.
for (const layout of layouts) {
  for (const mode of modes) {
    it(`sends the ${layout} ${mode} preview through the real request composition`, (context) => {
      // given: the frozen early and late measurement inputs, isolated from the account
      const fixture = workspace(context, layout);
      const before = fixture.state();
      // when: previewing in the launcher and giving the same input to the transport boundary
      const preview = fixture.cli(["--context", mode]);
      expect(preview.code, preview.stderr).toBe(0);
      const config = fixture.config(
        JSON.stringify({
          version: 1,
          context: mode,
          expectedDigest: preview.data.variantDigest,
        }),
      );
      const dispatch = fixture.dispatch(mode, "measurement", { config });
      // then: only the in-memory receiver sees real workflow requests
      expect(dispatch.code, dispatch.stderr).toBe(0);
      expect(dispatch.data).toMatchObject({
        earlyOutcome: "stopped",
        earlySummary: "The reviewed plan was declined.",
        lateOutcome: "ready",
        corrections: 1,
        presentedPlans: 1,
        earlyBatches: 0,
        failures: [],
        preparationFailure: null,
        earlyHistory: {
          approvals: ["declined"],
          reviews: [{ phase: "plan", round: 1 }],
        },
        lateHistory: {
          approvals: [],
          reviews: [
            { phase: "plan", round: 1 },
            { phase: "code", round: 1 },
            { phase: "code", round: 2 },
          ],
        },
      });
      expect(fixture.state()).toEqual(before);
      expect(existsSync(fixture.store)).toBe(false);
      expect(preview.stdout + dispatch.stdout + dispatch.stderr).not.toContain(
        personalMarker,
      );
      const { received, original } = dispatch.data;
      const roles = [
        "analyst",
        "planner",
        "planReviewer",
        "implementer",
        ...(layout === "orders" ? ["implementer"] : []),
        "codeReviewer",
        "corrector",
        "codeReviewer",
      ];
      expect(
        received.map(({ request }: { request: Request }) => request.role),
      ).toEqual(roles);
      expect(
        received.map(({ attempt }: { attempt: number }) => attempt),
      ).toEqual([...roles.slice(0, -1).map(() => 1), 2]);
      for (const [index, call] of received.entries()) {
        const request: Request = original[index];
        const role: Role = request.role;
        const predicted = preview.data.roles[role];
        const bytes = Buffer.from(call.request.prompt);
        const prefix = bytes.subarray(0, call.instructionBytes);
        const instructions = bytes
          .subarray(0, call.instructionBytes + call.templateBytes)
          .toString();
        expect(call.request).toMatchObject({
          role,
          taskId: request.taskId,
          schema: request.schema,
        });
        expect(call.request.schema).toEqual(request.schema);
        expect(bytes.subarray(call.instructionBytes).toString()).toBe(
          request.prompt,
        );
        const history =
          index < 3 ? dispatch.data.earlyHistory : dispatch.data.lateHistory;
        expect(
          baselineDigest(
            bytes.subarray(call.instructionBytes),
            history.snapshots,
          ),
        ).toBe("sha256:" + originalDigests[layout][index]);
        expect(call).toMatchObject({
          policyDigest: preview.data.policyDigest,
          variantDigest: preview.data.variantDigest,
          requested: { model: "gpt-6.2-sol", effort: "high" },
          actualModel: null,
          actualEffort: null,
          templateBytes: originalTemplates[layout][index],
          promptBytes: originalBytes[layout][index]! + call.instructionBytes,
          projectionDigest: sha256(prefix),
        });
        expect(predicted.requested).toEqual(call.requested);
        expect(predicted.maxTemplateBytes).toBe(call.templateBytes);
        expect(call.promptBytes).toBe(bytes.length);
        expect(call.instructionBytes).toBeLessThanOrEqual(
          predicted.instructionBytes,
        );
        if (index < 3 || mode === "baseline") {
          expect(call.projectionDigest).toBe(predicted.projectionDigest);
          expect(call.instructionBytes).toBe(predicted.instructionBytes);
          expect(call.sources).toEqual(predicted.sources);
        }
        if (mode === "baseline") {
          expect(call.instructionBytes).toBe(0);
          expect(instructions).not.toContain("Domain** makes decisions");
          continue;
        }

        // and: the versioned acceptance matrix survives decoration and scope narrowing
        const scopedWallet = layout === "wallet";
        const sections = Object.entries(acceptance.team).filter(
          ([name, row]) =>
            (row.roles as readonly string[]).includes(role) &&
            (scopedWallet ||
              ![
                "entryPointOrAdapter",
                "completeCliAndPersistenceFlow",
                "entryPointAdapterOrCompleteFlow",
                "durability",
                "readme",
              ].includes(name)),
        );
        for (const [, row] of sections) {
          for (const { source, fragments } of row.required) {
            const [path, section] = source.split("#");
            expect(
              call.sources.filter(
                (item: { path?: string; section?: string }) =>
                  item.path === path && item.section === section,
              ),
            ).toHaveLength(1);
            for (const fragment of fragments)
              expect(instructions).toContain(fragment);
          }
        }
        if (role === "analyst") {
          expect(instructions).toContain(
            "Summarize this small Java repository",
          );
          expect(instructions).not.toContain("reject dependency cycles");
        }
        for (const exclusion of acceptance.scope.exclusions) {
          if (!exclusion.roles.includes(role)) continue;
          for (const foreign of exclusion.instructions)
            expect(instructions).not.toContain(foreign);
        }
        if (layout === "orders") {
          for (const path of acceptance.fixtures.orders.inapplicableSources)
            expect(
              call.sources.some(
                (item: { path?: string }) => item.path === path,
              ),
            ).toBe(false);
        }
      }
      const reviews = received.filter(
        ({ request }: { request: Request }) => request.role === "codeReviewer",
      );
      expect(reviews[1].projectionDigest).toBe(reviews[0].projectionDigest);
      if (layout === "wallet") {
        expect(preview.data.release).toMatchObject({
          commitsAvailable: false,
          required: true,
          walletIntegrityRequirementAvailable: true,
          walletIntegrityVerified: null,
        });
        expect(received[1].request.prompt).toContain(
          "Retain the previous file on write failure.",
        );
      }
    }, 8_000);
  }
}

const projectFlowGuidance = "Check CLI commands against persisted state.";

function addProjectFlowRule(fixture: ReturnType<typeof workspace>) {
  fixture.write(
    "AGENTS.md",
    "# Wallet guidance\n\n- Complete business flows or deployed checks → [flow](rules/flow.md)\n",
  );
  fixture.write("rules/flow.md", `# Flow\n\n${projectFlowGuidance}\n`);
}

it("retains complete-flow guidance for the frozen Wallet CLI and persistence scope", (context) => {
  // given: the frozen Wallet scope includes CLI and persistence paths
  const fixture = workspace(context, "wallet");
  addProjectFlowRule(fixture);
  fixture.commit();
  const before = fixture.state();
  // when: building later requests from the supplied scope
  const result = fixture.dispatch("team", "wallet-cli-persistence");
  // then: implementation, review and correction all receive both flow rules
  expect(result.code, result.stderr).toBe(0);
  expect(result.data).toMatchObject({
    lateOutcome: "ready",
    presentedPlans: 0,
    corrections: 1,
  });
  const expectedPaths = [...acceptance.fixtures.wallet.fullScopePaths].sort();
  const [flow] = acceptance.team.completeCliAndPersistenceFlow.required;
  expect(result.data.received).toHaveLength(4);
  for (const [index, { request, sources }] of result.data.received.entries()) {
    expect([...result.data.original[index].scopePaths].sort()).toEqual(
      expectedPaths,
    );
    const [path, section] = flow!.source.split("#");
    expect(sources).toContainEqual({
      root: "distribution",
      path,
      section,
      reason: "scope-condition",
    });
    for (const fragment of flow!.fragments)
      expect(request.prompt).toContain(fragment);
    expect(request.prompt).toContain(projectFlowGuidance);
  }
  expect(fixture.state()).toEqual(before);
});

it("inherits new Wallet file obligations from its pinned adapter directory", (context) => {
  // given: supplied scope for only a new infrastructure file
  const fixture = workspace(context, "wallet");
  addProjectFlowRule(fixture);
  fixture.write(
    "src/main/java/desk/infrastructure/AGENTS.md",
    "# Storage adapter\nKeep the original file if a write fails.\n",
  );
  fixture.commit();
  const before = fixture.state();
  // when: the implementation, candidate reviews and correction reach dispatch
  const result = fixture.dispatch("team", "new-file");
  // then: adapter and durability guidance survive, while other scopes are omitted
  expect(result.code, result.stderr).toBe(0);
  expect(result.data).toMatchObject({
    lateOutcome: "ready",
    presentedPlans: 0,
    corrections: 1,
    failures: [],
  });
  expect(result.data.received).toHaveLength(4);
  for (const { request } of result.data.received) {
    expect(request.prompt).toContain(
      "Keep the original file if a write fails.",
    );
    expect(request.prompt).toContain(
      "Exercise real adapters and protocol clients",
    );
    expect(request.prompt).toContain("Delivery and recovery");
    expect(request.prompt).not.toContain("Component: complete business flows");
    expect(request.prompt).not.toContain(projectFlowGuidance);
    expect(request.prompt).not.toContain(
      "Give copyable commands and explain each purpose.",
    );
  }
  expect(fixture.state()).toEqual(before);
});

it("records the safe preview and call before reaching the transport", (context) => {
  // given: isolated project inputs and an owner-only output directory
  const guidance = "Use the fixture private directory rule.";
  const javaMarker = "Fixture Java data for request inspection.";
  const fixture = workspace(context, "orders", {
    "src/AGENTS.md": `# Source guidance\n${guidance}\n`,
    "src/Orders.java": `class Orders {} // ${javaMarker}\n`,
  });
  const recording = mkdtempSync(join(fixture.root, "recording-"));
  const before = fixture.state();
  // when: previewing and stopping the recorded experiment at its first transport
  const preview = fixture.cli(["--context", "team"]);
  const result = fixture.dispatch("team", "recording", { recording });
  // then: the receiver sees projected data and can already read private evidence
  expect(preview.code, preview.stderr).toBe(0);
  expect(result.code, result.stderr).toBe(0);
  expect(result.data.received).toHaveLength(1);
  expect(result.data.earlyOutcome).toBe("stopped");
  const [submission] = result.data.received;
  expect(submission.request.prompt).toContain(guidance);
  expect(submission.request.prompt).toContain(javaMarker);
  const manifestPath = join(recording, "context.json");
  const callsPath = join(recording, "calls.json");
  const reportPath = join(recording, "report.json");
  const historyPath = join(recording, "review-history.json");
  const { manifest, calls, historyEvents } = result.data.beforeTransport;
  expect(historyEvents).toEqual([
    "snapshot",
    "check-started",
    "check-completed",
    "attempt-started",
  ]);
  expect(JSON.parse(manifest)).toEqual(preview.data);
  expect(readFileSync(manifestPath, "utf8")).toBe(manifest);
  const reserved = {
    attemptId: "analyst.repository",
    role: "analyst",
    taskId: "repository",
    attempt: 1,
    projectionDigest: preview.data.roles.analyst.projectionDigest,
    policyDigest: preview.data.policyDigest,
    variantDigest: preview.data.variantDigest,
    instructionBytes: preview.data.roles.analyst.instructionBytes,
    templateBytes: preview.data.roles.analyst.maxTemplateBytes,
    promptBytes: Buffer.byteLength(submission.request.prompt),
    provider: "codex",
    requested: preview.data.roles.analyst.requested,
    actualModel: null,
    actualEffort: null,
    sessionId: null,
    start: null,
    end: null,
    durationMs: null,
    status: "reserved",
    usageKnown: null,
    signal: null,
    reason: null,
    recordingFailure: null,
    usage: null,
    apiEquivalent: null,
    exit: null,
  };
  expect(JSON.parse(calls)).toEqual([reserved]);
  const finalCalls = readFileSync(callsPath, "utf8");
  expect(JSON.parse(finalCalls)).toEqual([
    {
      ...reserved,
      end: expect.any(String),
      status: "not-started",
      reason: "Stopped at the transport boundary.",
    },
  ]);
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  expect(report).toMatchObject({
    contextManifestPath: manifestPath,
    reportPath,
    history: { checkpointPath: historyPath, reviewedPlanRef: null },
    calls: JSON.parse(finalCalls),
    outcome: {
      budget: { starts: 0 },
      attempts: [{ attemptId: reserved.attemptId, status: "not-started" }],
    },
    totals: {
      inputTokens: null,
      cachedInputTokens: null,
      outputTokens: null,
      reasoningOutputTokens: null,
      knownUsd: null,
      totalUsd: null,
    },
  });
  const history = JSON.parse(readFileSync(historyPath, "utf8"));
  expect(
    history.records.map(({ event }: { event: object }) => event),
  ).toContainEqual(
    expect.objectContaining({
      kind: "attempt-completed",
      attemptId: reserved.attemptId,
      status: "not-started",
      observed: null,
      usageKnown: null,
    }),
  );
  expect(statSync(recording).mode & 0o777).toBe(0o700);
  for (const path of [manifestPath, callsPath, reportPath, historyPath])
    expect(statSync(path).mode & 0o777).toBe(0o600);
  for (const marker of [
    guidance,
    javaMarker,
    fixture.task,
    fixture.repository,
    personalMarker,
    "src/AGENTS.md",
    "Domain** makes decisions",
  ])
    expect(manifest + calls + finalCalls).not.toContain(marker);
  expect(fixture.state()).toEqual(before);
});

it("refuses a packet that exceeds the history limit after projection", (context) => {
  // given: an undecorated request and schema that fit the exact byte limit
  const fixture = workspace(context, "orders");
  const recording = mkdtempSync(join(fixture.root, "recording-"));
  const before = fixture.state();
  const preview = fixture.cli(["--context", "team"]);
  expect(preview.code, preview.stderr).toBe(0);
  expect(preview.data.roles.analyst.instructionBytes).toBeGreaterThan(0);

  // when: applying the pinned instructions through the recorded launch path
  const result = fixture.dispatch("team", "packet-limit", { recording });

  // then: the enlarged packet never reaches transport or consumes admission
  expect(result.code, result.stderr).toBe(0);
  expect(result.data).toMatchObject({
    unprojectedPacketBytes: historyLimits.packet,
    received: [],
    earlyOutcome: "stopped",
  });
  const report = JSON.parse(
    readFileSync(join(recording, "report.json"), "utf8"),
  );
  expect(report).toMatchObject({
    ready: false,
    calls: [
      {
        role: "analyst",
        status: "not-started",
        reason: "packet-bound-exceeded",
        start: null,
        usage: null,
      },
    ],
    outcome: {
      budget: { starts: 0 },
      attempts: [{ attemptId: "analyst.repository", status: "not-started" }],
    },
  });
  expect(fixture.state()).toEqual(before);
});

for (const file of ["context.json", "calls.json"]) {
  it(`blocks the first transport when private ${file} cannot be written`, (context) => {
    // given: an existing manifest or an obstructed call journal
    const fixture = workspace(context, "orders");
    const recording = mkdtempSync(join(fixture.root, "recording-"));
    const obstruction = join(recording, file);
    if (file === "context.json")
      writeFileSync(obstruction, "Existing manifest", { mode: 0o600 });
    else mkdirSync(obstruction, { mode: 0o700 });
    const before = fixture.state();
    // when: attempting to start recording and submit the analyst request
    const result = fixture.dispatch("team", "recording", { recording });
    // then: no request reaches the receiver and no call is counted
    expect(result.code, result.stderr).toBe(0);
    expect(result.data.received).toEqual([]);
    if (file === "context.json") {
      expect(result.data.recordingFailure).toBe("EEXIST");
      expect(readFileSync(obstruction, "utf8")).toBe("Existing manifest");
      expect(existsSync(join(recording, "calls.json"))).toBe(false);
      expect(existsSync(join(recording, "report.json"))).toBe(false);
    } else {
      const report = JSON.parse(
        readFileSync(join(recording, "report.json"), "utf8"),
      );
      expect(report.calls).toMatchObject([
        { status: "not-started", recordingFailure: expect.any(String) },
      ]);
      expect(report.outcome.budget.starts).toBe(0);
      expect(report.ready).toBe(false);
    }
    expect(fixture.state()).toEqual(before);
  });
}

it("preserves client-default planner settings across a recorded replan", (context) => {
  // given: shared settings that resolve the planner without an effort override
  const fixture = workspace(context, "orders");
  const distribution = fixture.copyDistribution();
  const modelsPath = join(distribution, "config/models.json");
  const models = JSON.parse(readFileSync(modelsPath, "utf8"));
  models.provider_overrides.openai = {
    roles: {
      "deliver-task": { planner: { tier: "advanced", effort: "default" } },
    },
  };
  writeFileSync(modelsPath, JSON.stringify(models));

  // when: previewing and replanning after one blocking finding
  const preview = fixture.cli(["--context", "team"], { distribution });
  const replan = fixture.dispatch("team", "replan", { distribution });

  // then: attempt numbers advance and the requested settings and instructions stay pinned
  expect(preview.code, preview.stderr).toBe(0);
  expect(replan.code, replan.stderr).toBe(0);
  expect(replan.data).toMatchObject({
    earlyOutcome: "stopped",
    earlySummary: "The reviewed plan was declined.",
    presentedPlans: 1,
    earlyBatches: 0,
    failures: [],
    earlyHistory: {
      approvals: ["declined"],
      reviews: [
        { phase: "plan", round: 1 },
        { phase: "plan", round: 2 },
      ],
    },
  });
  expect(
    replan.data.received.map(({ attempt }: { attempt: number }) => attempt),
  ).toEqual([1, 1, 1, 2, 2]);
  expect(replan.data.received[3].projectionDigest).toBe(
    replan.data.received[1].projectionDigest,
  );
  expect(replan.data.received[4].projectionDigest).toBe(
    replan.data.received[2].projectionDigest,
  );
  for (const { request, requested, actualModel, actualEffort } of replan.data
    .received) {
    const role: Role = request.role;
    expect(requested).toEqual(preview.data.roles[role].requested);
    expect(requested).toEqual(
      role === "planReviewer"
        ? { model: "gpt-6.2-sol", effort: "high" }
        : { model: "gpt-6.2-sol" },
    );
    expect(actualModel).toBeNull();
    expect(actualEffort).toBeNull();
  }
}, 8_000);

it("applies a reviewer override only to code review dispatches", (context) => {
  // given: an explicit model and effort for the code reviewer
  const fixture = workspace(context, "orders");
  const settings = fixture.config(
    '{"codeReviewer":{"model":"fixture-review-model","effort":"medium"}}',
  );

  // when: previewing the settings and dispatching the later workflow roles
  const preview = fixture.cli(["--context", "team", "--settings", settings]);
  const unoverridden = fixture.cli(["--context", "team"]);
  const delivery = fixture.dispatch("team", "reviewer-override", { settings });

  // then: the configured pair reaches both code reviews and the other roles retain their settings
  expect(preview.code, preview.stderr).toBe(0);
  expect(unoverridden.code, unoverridden.stderr).toBe(0);
  expect(delivery.code, delivery.stderr).toBe(0);
  expect(delivery.data).toMatchObject({
    lateOutcome: "ready",
    corrections: 1,
    presentedPlans: 0,
    failures: [],
    lateHistory: { approvals: [] },
  });
  expect(
    delivery.data.received.map(
      ({ request }: { request: Request }) => request.role,
    ),
  ).toEqual([
    "implementer",
    "implementer",
    "codeReviewer",
    "corrector",
    "codeReviewer",
  ]);
  for (const { request, requested, actualModel, actualEffort } of delivery.data
    .received) {
    const role: Role = request.role;
    expect(requested).toEqual(preview.data.roles[role].requested);
    expect(requested).toEqual(
      role === "codeReviewer"
        ? { model: "fixture-review-model", effort: "medium" }
        : unoverridden.data.roles[role].requested,
    );
    expect(actualModel).toBeNull();
    expect(actualEffort).toBeNull();
  }
});

it("keeps the dispatch snapshot and policy pinned after the package source changes", (context) => {
  // given: an independent distribution and a clean Orders checkout
  const fixture = workspace(context, "orders");
  const distribution = fixture.copyDistribution();
  const preview = fixture.cli(["--context", "team"], { distribution });
  // when: a source is replaced after the first request reaches the receiver
  const result = fixture.dispatch("team", "frozen", { distribution });
  // then: later roles use the same verified snapshot, without reading the replacement
  expect(preview.code, preview.stderr).toBe(0);
  expect(result.code, result.stderr).toBe(0);
  expect(result.data.received).toHaveLength(8);
  for (const call of result.data.received) {
    expect(call.policyDigest).toBe(preview.data.policyDigest);
    expect(call.variantDigest).toBe(preview.data.variantDigest);
    expect(call.request.prompt).toContain("Domain** makes decisions");
    expect(call.request.prompt).not.toContain("Replaced source marker");
  }
}, 8_000);

for (const [input, reason] of [
  ["source required by implementation and correction", "missing-source"],
  ["required tool", "unsupported-capability"],
  ["new HEAD", "stale-project"],
] as const) {
  it(`refuses a ${input} before the first transport effect`, (context) => {
    // given: an isolated distribution or checkout that cannot satisfy every role
    const fixture = workspace(context, "orders");
    const distribution =
      input === "source required by implementation and correction"
        ? fixture.copyDistribution()
        : undefined;
    if (distribution)
      rmSync(
        join(
          distribution,
          "skills/implement-change/references/implement-one-assignment.md",
        ),
      );
    if (input === "required tool") {
      fixture.write("src/AGENTS.md", "# Java\nRequires: shell\n");
      fixture.commit();
    }
    // when: composing the transport, including an independently changed HEAD
    const result = fixture.dispatch(
      "team",
      input === "new HEAD" ? "stale" : "denied",
      distribution ? { distribution } : {},
    );
    // then: even the analyst cannot reach the receiver
    expect(result.code, result.stderr).toBe(0);
    expect(result.data.received).toEqual([]);
    expect(JSON.stringify(result.data)).toContain(reason);
    expect(existsSync(fixture.store)).toBe(false);
  });
}
