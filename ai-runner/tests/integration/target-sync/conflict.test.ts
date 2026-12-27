import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  decideSyncCommit,
  decideSyncPreview,
  decideResolution,
} from "../../../src/domain/conflicts/sync.js";
import {
  recordRoleCompletion,
  type RoleCompletionIntent,
} from "../../../src/domain/coordination/roles.js";
import { stageCheck } from "../../fixtures/target-sync/stage.js";
import type { EffectIntent } from "../../../src/domain/coordination/effects.js";
import { createOfflineCodexAdapter } from "../../../src/infrastructure/codex/adapter.js";
import { codexConflictTransport } from "../../../src/infrastructure/target-sync/codex.js";
import {
  inspectStoppedConflict,
  startConflictRole,
} from "../../../src/interfaces/target-sync/conflict.js";
import { conflictRoleOutputSchema } from "../../../src/interfaces/conflict-role/index.js";
import type { ConflictDecisionSubject } from "../../../src/interfaces/conflict-role/decision-context.js";
import { conflictAuthority } from "../../fixtures/target-sync/authority.js";
import { joinCleanup } from "../../fixtures/cli/children.js";
import { syncRoots } from "./fixtures.js";

const caseTimeout = 10_000;

async function ready(
  roots: string[],
  scenario: string,
  testSignal: AbortSignal,
) {
  // Start before Git setup and leave time to reap the launcher and remove the view.
  const signal = AbortSignal.any([
    testSignal,
    AbortSignal.timeout(caseTimeout - 2000),
  ]);
  const harness = await conflictAuthority(roots);
  const { fixture, git, initialEffect, source } = harness;
  const executable = join(fixture.root, "offline-conflict");
  const script = await readFile(
    new URL("../../fixtures/target-sync/conflict-sdk.mjs", import.meta.url),
    "utf8",
  );
  await writeFile(
    executable,
    `#!${process.execPath}\n${script.replace("SCENARIO", scenario)}`,
    { mode: 0o700 },
  );
  const bindings: unknown[] = [];
  const adapter = createOfflineCodexAdapter({
    executable,
    launcher: fileURLToPath(
      new URL("../../../src/infrastructure/codex/launcher.ts", import.meta.url),
    ),
    temporaryDirectory: fixture.privateRoot,
    conflictOutputSchema: conflictRoleOutputSchema,
    bindThread: async (binding) => {
      bindings.push(binding);
      return true;
    },
  });
  let current: EffectIntent["expected"] = initialEffect;
  const ports = {
    git,
    source,
    readEffect: () => current,
    effects: {
      ...source,
      async apply(intent: EffectIntent) {
        if (
          intent.expected.version !== current.version ||
          current.state !== "reserved"
        )
          return "conflict" as const;
        current = {
          ...current,
          state: "executing",
          version: current.version + 1,
          slot: { reservation: current.reservation, state: "executing" },
        };
        return "recorded" as const;
      },
    },
    readProcedure: async (path: string) =>
      readFile(new URL(`../../../../${path}`, import.meta.url), "utf8"),
    readConflictDecisions: async (subject: ConflictDecisionSubject) => ({
      kind: "verified" as const,
      subject,
      clarifications: [],
    }),
    transport: codexConflictTransport(adapter, {
      rules: "Use the approved conflict input.",
      maxPromptBytes: 64 * 1024,
    }),
  };
  return {
    ...harness,
    ports,
    bindings,
    async start() {
      signal.throwIfAborted();
      const result = await startConflictRole(
        harness.command,
        harness.integration,
        ports,
        signal,
      );
      signal.throwIfAborted();
      return result;
    },
    changeCurrent(patch: Partial<typeof current>) {
      current = { ...current, ...patch };
    },
  };
}

it(
  "runs one bounded read-only SDK attempt and isolates a proposal that retains both behaviors",
  async (testContext) => {
    using _cleanup = joinCleanup(testContext);
    // given: an approved reservation and real conflict on pinned main
    using owned = syncRoots();
    const fixture = await ready(owned.roots, "compatible", testContext.signal);
    const { ports, integration, start } = fixture;

    // when: starting, then redelivering that same reservation
    const launch = await start();
    const duplicate = await start();

    // then: only one SDK attempt observes a scoped read-only projection
    if (launch.kind !== "dispatched") throw Error(launch.kind);
    expect(duplicate.kind).not.toBe("dispatched");
    expect(launch.observation).toMatchObject({
      kind: "completed",
      exit: "stopped",
    });
    expect(fixture.bindings).toHaveLength(1);
    expect(
      decideSyncPreview(
        fixture.request,
        { ...fixture.facts, conflictsStarted: 1 },
        fixture.source,
      ),
    ).toMatchObject({ kind: "paused", reason: "conflict-limit" });
    expect(fixture.bindings[0]).toMatchObject({
      outputMode: { kind: "conflict", version: 1, previewId: "preview" },
    });
    const result = await inspectStoppedConflict(
      structuredClone(launch.prepared),
      integration,
      async () => launch.observation,
      ports,
    );
    if (result.kind !== "resolution-observed")
      throw Error(JSON.stringify(result));
    expect(result.observation.changedPaths).toEqual(["src/file"]);
    expect(
      fixture.fixture.git("show", `${result.observation.tree}:src/file`),
    ).toBe("retain task behavior\nretain main behavior");
    expect(fixture.fixture.git("rev-parse", integration.ref)).toBe(
      fixture.fixture.binding.taskHead,
    );
    expect(fixture.fixture.git("rev-parse", "main")).toBe(
      fixture.fixture.binding.mainTip,
    );
  },
  caseTimeout,
);

it.for([
  ["question", "hold-for-owner", undefined],
  ["unknown", "rejected", "unknown-main-source"],
  ["outside", "rejected", "invalid-edit-scope"],
] as const)(
  "handles %s with no task ref effect",
  { timeout: caseTimeout },
  async ([scenario, kind, reason], testContext) => {
    using _cleanup = joinCleanup(testContext);
    // given: an approved conflict with a scripted response from the locked SDK
    using owned = syncRoots();
    const { ports, integration, start, fixture } = await ready(
      owned.roots,
      scenario,
      testContext.signal,
    );
    const launched = await start();
    if (launched.kind !== "dispatched") throw Error(launched.kind);
    expect(launched.observation).toMatchObject({
      kind: "completed",
      exit: "stopped",
    });

    // when: the trusted adapter inspects the exact stopped turn
    const result = await inspectStoppedConflict(
      launched.prepared,
      integration,
      async () => launched.observation,
      ports,
    );

    // then: the response yields a local hold or rejection and no Git incorporation
    expect(result).toMatchObject({ kind, ...(reason ? { reason } : {}) });
    if (kind === "hold-for-owner")
      expect(result).toMatchObject({
        owner: { runId: integration.runId },
        sync: fixture.binding,
        question: { reason: "incompatible-business-rules" },
      });
    expect(fixture.git("rev-parse", integration.ref)).toBe(
      fixture.binding.taskHead,
    );
    expect(fixture.git("rev-parse", "main")).toBe(fixture.binding.mainTip);
  },
);

it(
  "rereads the trusted receipt chain and rejects a restored response that exceeds the approved UTF-8 limit",
  async (testContext) => {
    using _cleanup = joinCleanup(testContext);
    // given: a stopped exact reservation and a serialized request reconstructed after restart
    using owned = syncRoots();
    const harness = await ready(owned.roots, "compatible", testContext.signal);
    const { ports, integration, start, command } = harness;
    const launched = await start();
    if (
      launched.kind !== "dispatched" ||
      !("output" in launched.observation) ||
      !("wire" in launched.observation.output)
    )
      throw Error("Expected stopped SDK response");
    const prepared = {
      ...structuredClone(launched.prepared),
      outputBytes: 8192,
    };
    const wire = launched.observation.output.wire.replace(
      "Preserve the audited behavior",
      "é".repeat(350),
    );
    expect(wire.length).toBeLessThan(1024);
    expect(Buffer.byteLength(wire)).toBeGreaterThan(1024);
    harness.changeCurrent({
      state: "observed",
      slot: { reservation: command.reservation, state: "observed" },
    });

    // when: the restored response exceeds the canonical byte cap or its chain is unavailable
    const output = {
      kind: "completed",
      exit: "stopped",
      output: { kind: "proposal", wire },
    } as const;
    const oversized = await inspectStoppedConflict(
      prepared,
      integration,
      async () => output,
      ports,
    );
    harness.changeCurrent({ conflictChain: null });
    const missingChain = await inspectStoppedConflict(
      prepared,
      integration,
      async () => launched.observation,
      ports,
    );

    // then: neither untrusted response is applied to Git
    expect(oversized).toEqual({ kind: "rejected", reason: "output-limit" });
    expect(missingChain).toEqual({
      kind: "rejected",
      reason: "stale-conflict-input",
    });
    expect(harness.fixture.git("rev-parse", integration.ref)).toBe(
      harness.fixture.binding.taskHead,
    );
  },
  caseTimeout,
);

it(
  "blocks a plausible scoped proposal that drops the main behavior at the independent stage check",
  async (testContext) => {
    using _cleanup = joinCleanup(testContext);
    // given: a stopped syntactically valid proposal and its isolated resolution tree
    using owned = syncRoots();
    const context = await ready(owned.roots, "loses-main", testContext.signal);
    const { ports, integration, start, fixture } = context;
    const launch = await start();
    if (launch.kind !== "dispatched") throw Error(launch.kind);
    const applied = await inspectStoppedConflict(
      launch.prepared,
      integration,
      async () => launch.observation,
      ports,
    );
    if (applied.kind !== "resolution-observed") throw Error(applied.kind);
    const { observation: result } = applied;
    const { reservation, version } = ports.readEffect();
    if (reservation.target.kind !== "model") throw Error("resolver");
    const { assignment } = reservation.target;
    const completion: { value?: RoleCompletionIntent } = {};
    const ended = await recordRoleCompletion(
      {
        assignment,
        reservationId: reservation.id,
        expectedVersion: version,
        transitionId: "resolution-transition",
        eventId: "resolution-event",
        observationId: result.observationId,
      },
      {
        version,
        role: {
          reservation: { ...reservation, target: reservation.target },
          state: "executing",
        },
        previous: null,
        observation: {
          assignment,
          reservationId: reservation.id,
          observationId: result.observationId,
          exit: "stopped",
          observed: { model: null, effort: null },
          result: {
            kind: "resolution",
            tree: result.tree,
            changedPaths: result.changedPaths,
            unresolvedPaths: result.unresolvedPaths,
          },
        },
      },
      {
        async apply(intent) {
          completion.value = intent;
          return "recorded";
        },
      },
    );
    expect(ended.kind).toBe("recorded");
    if (!completion.value) throw Error("resolver completion");
    const facts = {
      branch: context.request.branch,
      observation: result,
      effect: { reservation, state: "observed" as const },
      completion: completion.value,
      assignment: {
        assignmentId: assignment.id,
        worker: assignment.actor,
        reservation: context.conflict.reservation,
      },
    };
    const decision = decideResolution(result, facts);
    if (decision.kind !== "prepare-checks") throw Error(decision.kind);

    // when: the independent stage evidence checks both parents' behaviors
    const checked = await stageCheck(context, decision.candidate, facts);
    const denied = decideSyncCommit(
      {
        ...context.request,
        expectedVersion: checked.facts.stateVersion,
        reservationId: "denied",
        candidate: decision.candidate,
        commit: "a".repeat(40),
        checkBindings: checked.facts.checks.bindings,
        reviewId: "claimed-review",
      },
      { ...checked.facts, review: null, effectSlot: null },
      checked.source,
    );

    // then: accepted wire and a valid tree do not let the resolver bypass the check
    expect(checked.passed).toBe(false);
    expect(denied).toMatchObject({
      kind: "paused",
      reason: "mandatory-stage-check-failed",
    });
    expect(fixture.git("rev-parse", integration.ref)).toBe(
      fixture.binding.taskHead,
    );
    expect(fixture.git("rev-parse", "main")).toBe(fixture.binding.mainTip);
  },
  caseTimeout,
);
