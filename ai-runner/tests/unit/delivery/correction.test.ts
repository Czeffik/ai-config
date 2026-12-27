import { readyStep, scheduling } from "./fixtures.js";
import { expect, it, vi } from "vitest";
import {
  requestCorrection,
  type CorrectionPort,
  type AuthorizedCorrectionIntent,
} from "../../../src/domain/delivery/correction.js";
import { digest, h0, workflowFixture, integrationLookup } from "./fixtures.js";
it("reserves a bounded correction only for the bound blocking review", async () => {
  // given: A has a blocking review on the current chain tip
  const { approved, planRef, input, c, a, hc } = workflowFixture();
  const finding = {
    id: "f1",
    location: "src/file",
    severity: "must-fix",
    priority: "P1",
    rule: "rule",
    trigger: "trigger",
    impact: "impact",
    evidence: ["evidence"],
    reproduction: "case",
    expectedResolution: "repair",
  };
  const command = {
    state: approved.state,
    digest,
    planRef,
    operator: "operator-1",
    authority: input.authority,
    expectedVersion: 4,
    phase: "fixing",
    observedHead: hc,
    links: [c],
    cardId: "A",
    candidate: a.candidate,
    review: { ...a.review, findings: [finding] },
    failedCheck: null,
    failedAttemptId: null,
    recheckId: "recheck",
    completed: 0,
    started: 2,
    spentUsd: "0",
    workerEffects: [],
    attemptId: "correction",
    stepGeneration: 1,
    previousAttemptId: null,
    eventId: "event",
    uncertain: false,
  };
  const writes: AuthorizedCorrectionIntent[] = [];
  const source = {
    runId: "run",
    cardId: "A",
    head: hc,
    evidence: command.review,
  };
  const port = {
    ...integrationLookup(c),
    activeEffects: () => [],
    schedule: () => scheduling("fixing", ["A"]),
    step: readyStep(),
    currentCorrection: () => source,
    correctionStarts: () => ({
      runId: "run",
      planRef,
      cardId: "A",
      attempts: [],
    }),
    async apply(intent) {
      writes.push(intent);
      return { kind: "recorded" };
    },
  } satisfies CorrectionPort;

  // when: the single allowed start stopped before completing
  const retry = { ...command, stepGeneration: 2, previousAttemptId: "stopped" };
  const stopped = await requestCorrection(retry, {
    ...port,
    step: readyStep(2, "stopped"),
    correctionStarts: () => ({
      ...port.correctionStarts(),
      attempts: ["stopped"],
    }),
    priorAttempt: () => ({
      runId: "run",
      planRef,
      cardId: "A",
      role: "correction",
      scope: "card",
      generation: 1,
      attemptId: "stopped",
      status: "verified-stopped",
    }),
  });
  // then: a stopped start, an exhausted allowance and uncertainty all pause
  expect(stopped).toEqual({ kind: "paused", reason: "correction-unavailable" });
  for (const change of [{ completed: 1 }, { uncertain: true }]) {
    expect(
      await requestCorrection({ ...command, ...change }, port),
      JSON.stringify(change),
    ).toEqual({
      kind: "paused",
      reason: "correction-unavailable",
    });
  }

  // when: current evidence is absent or belongs to a different card
  for (const evidence of [null, { ...source, cardId: "C" }]) {
    const result = await requestCorrection(command, {
      ...port,
      currentCorrection: () => evidence,
    });
    // then: missing provenance is rejected independently of the correction limit
    expect(result).toEqual({ kind: "rejected", reason: "unverified-trigger" });
  }
  for (const change of [
    { observedHead: h0 },
    { authority: { ...command.authority, actor: "other" } },
  ]) {
    expect(
      await requestCorrection({ ...command, ...change }, port),
      JSON.stringify(change),
    ).toEqual({
      kind: "rejected",
      reason: "invalid-state",
    });
  }
  expect(
    await requestCorrection(
      {
        ...command,
        review: { ...command.review, reviewer: command.review.worker },
      },
      port,
    ),
  ).toEqual({ kind: "rejected", reason: "invalid-command" });
  expect(
    await requestCorrection(command, {
      ...port,
      activeEffects: () => [{ cardId: "A", status: "reserved" }],
    }),
  ).toEqual({ kind: "rejected", reason: "invalid-state" });
  expect(writes).toEqual([]);

  // when: the stored review and the command agree on each blocking severity
  for (const severity of ["must-fix", "should-fix"]) {
    const review = { ...command.review, findings: [{ ...finding, severity }] };
    const result = await requestCorrection(
      { ...command, review },
      {
        ...port,
        currentCorrection: () => ({ ...source, evidence: review }),
      },
    );
    // then: the exact binding can reserve one correction
    expect(result.kind).toBe("requested");
  }
  expect(writes.map((intent) => intent.review?.findings[0]?.severity)).toEqual([
    "must-fix",
    "should-fix",
  ]);
});

it.each(["check", "review"])(
  "uses only the current %s trigger and carries it across independent commits",
  async (kind) => {
    // given: A was blocked at the original parent until C was recorded
    for (const conflict of [false, true]) {
      const { input, planRef, a, c, hc } = workflowFixture(conflict);
      const review = {
        ...a.review,
        findings: [
          {
            id: "F1",
            location: "src/x",
            severity: "must-fix",
            priority: "P1",
            rule: "rule",
            trigger: "bug",
            impact: "impact",
            evidence: ["proof"],
            reproduction: "case",
            expectedResolution: "fix",
          },
        ],
      };
      const failedCheck = {
        ...a.checkReceipts[0]!,
        passed: false,
        observedExitCode: 1,
      };
      const evidence = kind === "review" ? review : failedCheck;
      const command = {
        state: input.state,
        digest,
        planRef,
        operator: input.operator,
        authority: input.authority,
        expectedVersion: 4,
        phase: "fixing",
        observedHead: hc,
        links: [c],
        cardId: "A",
        candidate: a.candidate,
        review: kind === "review" ? review : null,
        failedCheck: kind === "check" ? failedCheck : null,
        failedAttemptId: kind === "check" ? failedCheck.attemptId : null,
        recheckId: kind === "review" ? "recheck" : null,
        completed: 0,
        started: 2,
        spentUsd: "0",
        workerEffects: [],
        attemptId: "new",
        stepGeneration: 1,
        previousAttemptId: null,
        eventId: "event",
        uncertain: false,
      };
      const scope = { runId: "run", planRef, cardId: "A" };
      const apply = vi.fn<CorrectionPort["apply"]>(async () => ({
        kind: "recorded",
      }));
      const historical = { runId: "run", cardId: "A", head: hc, evidence };
      const source = { ...historical, head: h0 };
      const port = {
        ...integrationLookup(c),
        apply,
        activeEffects: () => [],
        schedule: () => scheduling("fixing", ["A"]),
        step: readyStep(),
        correctionStarts: () => ({ ...scope, attempts: [] }),
        checkAttempt: () => ({
          ...scope,
          kind: "check-attempt",
          id: failedCheck.attemptId,
          recipeId: failedCheck.recipeId,
          candidate: a.candidate,
        }),

        currentCorrection: vi.fn(() => source),
      };
      // when: a newer trigger exists for the same card and HEAD
      for (const changed of [
        { candidate: h0 },
        { id: "other" },
        { attemptId: "other" },
      ]) {
        expect(
          (
            await requestCorrection(command, {
              ...port,
              currentCorrection: () => ({
                ...historical,
                evidence: { ...evidence, ...changed },
              }),
            })
          ).kind,
        ).toBe("rejected");
      }
      expect(
        (
          await requestCorrection(command, {
            ...port,
            currentCorrection: () => ({ ...source, head: "9".repeat(40) }),
          })
        ).kind,
      ).toBe("rejected");
      expect(
        (await requestCorrection(command, { ...port, integration: () => null }))
          .kind,
      ).toBe("rejected");
      expect(apply).not.toHaveBeenCalled();
      if (!conflict) {
        // when: the current trigger is replaced before the atomic reservation
        const superseded = {
          ...source,
          evidence: { ...source.evidence, id: "newer" },
        };
        const compare = vi.fn<CorrectionPort["apply"]>(async (intent) => ({
          kind:
            intent.trigger.evidence.id === superseded.evidence.id
              ? "recorded"
              : "conflict",
        }));
        expect(
          (await requestCorrection(command, { ...port, apply: compare })).kind,
        ).toBe("rejected");
        expect(compare).toHaveBeenCalledOnce();
      }
      // then: only the current failure survives a proven independent advance, with a new start at hc
      expect((await requestCorrection(command, port)).kind).toBe(
        conflict ? "rejected" : "requested",
      );
      expect(port.currentCorrection).toHaveBeenCalledWith("run", planRef, "A");
      if (conflict) expect(apply).not.toHaveBeenCalled();
      else
        expect(apply.mock.calls[0]![0]).toMatchObject({
          observedHead: hc,
          trigger: source,
          links: [c],
        });
    }
  },
);
