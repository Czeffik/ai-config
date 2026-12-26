import { expect, it } from "vitest";
import { approve } from "../../fixtures/delivery/approved.js";
import {
  competeForRecovery,
  expectNewEpoch,
  recoveryReads,
} from "../../fixtures/recovery/restart.js";
import {
  command,
  hasRecoveryImage,
  recoveryWorkspace,
} from "../../fixtures/recovery/workspace.js";

const cases = [
  {
    role: "implementer",
    scenario: "manual",
    phase: "implementing",
    approval: "delivery",
    completedTurns: 0,
    spent: "0",
  },
  {
    role: "correction",
    scenario: "should-fix",
    phase: "fixing",
    approval: "correction",
    completedTurns: 2,
    spent: "0.750",
  },
] as const;

it.skipIf(!hasRecoveryImage).each(cases)(
  "exposes an interrupted $role role reservation before worktree declaration",
  async ({ role, scenario, phase, approval, completedTurns, spent }) => {
    // given: an approved one-card run with a scripted implementer and independent reviewer
    const fixture = recoveryWorkspace(scenario);
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const live = command("execute", "task", ref, "--live");
      const { owner, status, inspect, report, evidence, checkpoint, stored } =
        recoveryReads(fixture, "task", ref);

      // when: the foreground stops after recording the role reservation and allocating its session
      const stopped = fixture.invoke(live, `${role}-role-reserved`);
      expect(stopped.signal, JSON.stringify(stopped)).toBe("SIGKILL");
      const witness = fixture.interruption();
      expect(witness).toMatchObject({
        bucket: "role-approval",
        value: {
          kind: approval,
          intent: { cardId: "C", step: { ...owner, role, generation: 1 } },
        },
      });
      const { attemptId, eventId, step } = witness.value.intent;
      const reason = "role-reservation-needs-inspection";
      const hold = {
        reason,
        cardId: "C",
        attemptId,
        generation: step.generation,
      };
      const transition = eventId ?? `role-reserved:${attemptId}`;
      const turns = fixture.turns();
      expect(turns).toHaveLength(completedTurns);
      const refs = fixture.git("show-ref");
      const worktrees = fixture.git("worktree", "list", "--porcelain");
      const statusProof = {
        ...owner,
        phase,
        head: fixture.mainTip,
        sessionsStarted: completedTurns + 1,
        spentUsd: spent,
        executionLimits: {
          budget: "available",
          budgetUsd: "10",
          sessionLimit: 12,
          sessionsRemaining: 11 - completedTurns,
        },
        readyReceipt: null,
        workerHolds: [hold],
      };
      const assertUndeclared = () => {
        for (const bucket of [
          "worker-reservation",
          "worktree-proposal",
          "model-assignment",
        ])
          expect(stored(bucket, attemptId)).toBeNull();
        expect(stored("effect-key", "task", "model", attemptId)).toBeNull();
        expect(stored("role-result", "task", attemptId)).toBeNull();
      };

      // then: inspection exposes the original role attempt before any worker claim exists
      const initial = status();
      expect(initial).toMatchObject(statusProof);
      expect(initial.workerHolds).toEqual([hold]);
      expect(fixture.cli(["resume", "task"]).data.workerHolds).toEqual([hold]);
      const plain = fixture.cli(["resume", "task"], undefined, false);
      expect(plain.code, plain.stderr).toBe(0);
      expect(plain.stdout.split("\n")).toContain(
        `Remaining risk Worker recovery (${reason}) for card "C", attempt "${attemptId}", generation ${step.generation}.`,
      );
      expect(fixture.cli(["plan", "task"]).data.profile.target).toMatchObject({
        repository: fixture.repository,
        branch: "codex/cli-fixture",
      });
      expect(
        worktrees
          .split("\n\n")
          .filter((entry) =>
            entry.split("\n").includes("branch refs/heads/codex/cli-fixture"),
          ),
      ).toEqual([expect.stringContaining(`\nHEAD ${fixture.mainTip}\n`)]);
      expect(evidence(transition)).toMatchObject({
        ...owner,
        kind: "role-reserved",
        evidence: { attemptId },
      });
      assertUndeclared();
      const allocated = report().detail;

      // and: every competing resume admits a fresh checkpoint and preserves the same hold
      for (let reopen = 0; reopen < 2; reopen += 1) {
        const previousEpoch = checkpoint()?.epochDigest;
        const responses = await competeForRecovery(fixture, [
          ...live,
          "--resume",
        ]);
        expectNewEpoch(checkpoint(), previousEpoch);
        for (const response of responses) {
          expect(response).toMatchObject({
            code: 0,
            signal: null,
            stderr: "",
            data: {
              ...statusProof,
              activeSupervisor: false,
              delivery: { kind: "wait", reason },
            },
          });
          expect(response.data.workerHolds).toEqual([hold]);
        }
        expect(status()).toMatchObject({
          ...statusProof,
          effects: initial.effects,
        });
        expect(inspect()).toMatchObject({ ...owner, effects: [] });
        expect(report().detail).toEqual(allocated);
        expect(stored("role-approval", attemptId)).toEqual(witness.value);
        expect(stored("role-step", attemptId)).toEqual([
          "task",
          ref,
          role,
          "card",
          "C",
        ]);
        if (role === "correction")
          expect(stored("correction-start", "task", ref, "C")).toEqual([
            attemptId,
          ]);
        assertUndeclared();
        expect(fixture.turns()).toEqual(turns);
        expect(fixture.git("show-ref")).toBe(refs);
        expect(fixture.git("worktree", "list", "--porcelain")).toBe(worktrees);
      }
    } finally {
      fixture.dispose();
    }
  },
  90_000,
);
