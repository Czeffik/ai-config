import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { Worktree } from "../../../src/domain/coordination/identity.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { approve } from "../../fixtures/delivery/approved.js";
import {
  competeForRecovery,
  expectNewEpoch,
  expectReadyResponses,
  recoveryReads,
} from "../../fixtures/recovery/restart.js";
import {
  command,
  hasRecoveryImage,
  recoveryWorkspace,
} from "../../fixtures/recovery/workspace.js";

const cases = [
  {
    point: "reservation",
    bucket: "worker-reservation",
    phase: "implementing",
    turns: 0,
    workers: 0,
    spent: "0",
    outcome: "worker-reservation-needs-inspection",
  },
  {
    point: "registration",
    bucket: "claim",
    phase: "implementing",
    turns: 0,
    workers: 1,
    spent: "0",
    outcome: "worker-registration-needs-inspection",
  },
  {
    point: "model-write",
    bucket: "runtime-stop",
    phase: "implementing",
    turns: 1,
    workers: 1,
    spent: "0",
    outcome: "reconciliation-required",
  },
  {
    point: "check-finished",
    bucket: "checker-diagnostics",
    phase: "implementing",
    turns: 1,
    workers: 1,
    spent: "0.375",
    outcome: "reconciliation-required",
  },
  {
    point: "review-recorded",
    bucket: "code-review",
    phase: "reviewed",
    turns: 2,
    workers: 1,
    spent: "0.750",
    outcome: "ready",
  },
  {
    point: "commit-written",
    bucket: "effect",
    phase: "reviewed",
    turns: 2,
    workers: 1,
    spent: "0.750",
    outcome: "commit-hold",
  },
  {
    point: "worker-removed",
    bucket: "effect",
    phase: "ready",
    turns: 3,
    workers: 0,
    spent: "1.125",
    outcome: "cleanup-hold",
  },
] as const;

const commitHold =
  "ai-runner [git-state] The registered task ref or owned checkout differs from the approved execution baseline.\n";
const cleanupHold =
  "ai-runner [store] Local operation failed. Inspect the store and Git state before retrying.\n";
const inspectionRisk =
  "Unsettled effects require inspection before delivery can continue.";
const limits = (started: number) => ({
  budget: "available",
  budgetUsd: "10",
  sessionLimit: 12,
  sessionsRemaining: 12 - started,
});

type Point = (typeof cases)[number]["point"];
type Witness = ReturnType<ReturnType<typeof recoveryWorkspace>["interruption"]>;

function workerPaths(store: string) {
  using db = openStorage(store, "read-only");
  return db.read((tx) =>
    tx
      .all<Worktree>("worktree")
      .filter(
        ({ ref, access, path }) =>
          ref !== "refs/heads/codex/cli-fixture" &&
          access === "write" &&
          existsSync(join(path, ".git")),
      )
      .map(({ path }) => path),
  );
}

function interruptedProofKey(
  point: Point,
  value: Witness["value"],
  owner: { runId: string; planRef: string },
): string[] {
  switch (point) {
    case "reservation":
      expect(value).toMatchObject({
        ...owner,
        cardId: "C",
        generation: 1,
        status: "pending",
      });
      return [value.attemptId];
    case "registration":
      expect(value).toMatchObject({ ...owner, cardId: "C", generation: 1 });
      return [value.id];
    case "check-finished":
      expect(value).toMatchObject({
        kind: "observed",
        receipt: { passed: true },
      });
      return [owner.runId, owner.planRef, value.receipt.attemptId];
    case "review-recorded":
      expect(value).toMatchObject({
        kind: "code-review",
        runId: owner.runId,
        cardId: "C",
        outcome: "passed",
      });
      return [value.review.id];
    default:
      return [value.reservation.id];
  }
}

function pendingEffect(point: Point, id: string) {
  const kinds: Partial<Record<Point, string>> = {
    "model-write": "model",
    "check-finished": "ordinary-check",
    "worker-removed": "remove-worktree",
  };
  const kind = kinds[point];
  return kind ? [{ id, kind, state: "executing" }] : [];
}

it.skipIf(!hasRecoveryImage).each(cases)(
  "reopens twice after $point without repeating its side effect",
  async ({ point, bucket, phase, turns, workers, spent, outcome }) => {
    // given: an approved one-card run with a local synthetic SDK and bounded charges
    const fixture = recoveryWorkspace("manual");
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const live = command("execute", "task", ref, "--live");
      const { owner, status, inspect, report, evidence, checkpoint, stored } =
        recoveryReads(fixture, "task", ref);

      // when: the foreground is killed after the exact durable boundary
      const stopped = fixture.invoke(live, point);
      expect(stopped.signal, JSON.stringify(stopped)).toBe("SIGKILL");
      const witness = fixture.interruption();
      expect(witness.bucket).toBe(bucket);
      const started = fixture.turns();
      expect(started).toHaveLength(turns);
      expect(checkpoint()).toBeNull();

      const stoppedState = status();
      const prelaunch = point === "reservation" || point === "registration";
      const hold = prelaunch
        ? {
            reason: outcome,
            cardId: "C",
            attemptId: witness.value.attemptId,
            claimId:
              point === "registration"
                ? witness.value.id
                : witness.value.claimId,
            generation: 1,
          }
        : null;
      const workerHolds = hold ? [hold] : [];
      expect(stoppedState.workerHolds ?? []).toEqual(workerHolds);
      if (hold) {
        expect(fixture.cli(["resume", "task"]).data.workerHolds).toEqual(
          workerHolds,
        );
        const description = `Worker recovery (${hold.reason}) for card "C", attempt "${hold.attemptId}", claim "${hold.claimId}", generation 1.`;
        for (const operation of ["status", "resume"]) {
          const plain = fixture.cli([operation, "task"], undefined, false);
          expect(plain.code, plain.stderr).toBe(0);
          expect(plain.stdout.split("\n")).toContain(
            `Remaining risk ${description}`,
          );
        }
      }
      if (point === "reservation") {
        const foreign = JSON.parse(fixture.draft);
        foreign.profile.target.branch = "codex/independent";
        const foreignRef = approve(fixture, "foreign", JSON.stringify(foreign));
        const other = recoveryReads(fixture, "foreign", foreignRef).status();
        expect(other).toMatchObject({
          runId: "foreign",
          planRef: foreignRef,
          sessionsStarted: 0,
        });
        expect(other.workerHolds ?? []).toEqual([]);
      }

      const sessionSlots = Math.max(1, turns);
      expect(stoppedState).toMatchObject({
        ...owner,
        phase,
        sessionsStarted: sessionSlots,
        spentUsd: spent,
        executionLimits: limits(sessionSlots),
      });
      const stoppedWorkers = workerPaths(fixture.store);
      expect(stoppedWorkers).toHaveLength(workers);
      const stoppedRefs = fixture.git("show-ref");
      const stoppedHead = fixture.git("rev-parse", "codex/cli-fixture");

      const modelWrite =
        point === "model-write"
          ? JSON.parse(
              readFileSync(join(fixture.root, "sdk-writes.jsonl"), "utf8"),
            )
          : null;
      if (modelWrite) {
        expect(modelWrite.content).toContain("originalCents - deductionCents");
        expect(witness.value.observation).toMatchObject({
          kind: "completed",
          exit: "stopped",
        });
      }

      const key = interruptedProofKey(point, witness.value, owner);
      const originalProof = stored(bucket, ...key);
      if (point === "worker-removed") {
        expect(originalProof).toMatchObject({
          state: "executing",
          reservation: witness.value.reservation,
        });
        const worker = witness.value.reservation.target.worktree;
        expect(existsSync(worker.path)).toBe(false);
        expect(stoppedRefs).not.toContain(worker.ref);
      } else {
        expect(originalProof).toEqual(witness.value);
      }
      const originalReservation =
        point === "registration"
          ? stored("worker-reservation", witness.value.attemptId)
          : null;
      if (point === "registration")
        expect(originalReservation).toMatchObject({
          ...owner,
          claimId: witness.value.id,
          attemptId: witness.value.attemptId,
          status: "registered",
          path: stoppedWorkers[0],
        });

      const pending = pendingEffect(point, key.at(-1)!);
      expect(inspect()).toMatchObject({ ...owner, effects: pending });
      if (point === "commit-written") {
        expect(stoppedHead).not.toBe(stoppedState.head);
        expect(
          stoppedState.effects.filter(
            ({ target }: { target: string }) => target === "commit",
          ),
        ).toEqual([{ id: key[0], target: "commit", state: "observed" }]);
      }
      const stoppedReport = report();

      // then: every competing round either reaches the exact checkpoint or exposes the original hold
      const resume = [...live, "--resume"];
      let readyState: {
        checkpoint: ReturnType<typeof status>;
        refs: string;
      } | null = null;
      for (let reopen = 0; reopen < 2; reopen += 1) {
        const previousEpoch = checkpoint()?.epochDigest;
        const responses = await competeForRecovery(fixture, resume);

        if (outcome === "commit-hold" || outcome === "cleanup-hold") {
          for (const result of responses)
            expect(result).toMatchObject({
              code: 1,
              signal: null,
              stderr: outcome === "commit-hold" ? commitHold : cleanupHold,
              data: undefined,
            });
        } else if (outcome !== "ready") {
          for (const result of responses)
            expect(result).toMatchObject({
              code: 0,
              signal: null,
              stderr: "",
              data: owner,
            });
        }
        if (outcome === "commit-hold") {
          expect(checkpoint()).toBeNull();
          expect(inspect("--effect", key[0]!)).toMatchObject({
            ...owner,
            effect: key[0],
            status: "observed",
            writerStatus: "active-or-unknown",
            observation: null,
            observed: {
              commit: stoppedHead,
              parents: [fixture.mainTip],
              clean: true,
            },
          });
        } else {
          expectNewEpoch(checkpoint(), previousEpoch);
        }

        const current = status();
        const after = fixture.turns();
        expect(after.slice(0, turns)).toEqual(started);
        for (const field of ["attemptId", "sessionId"] as const)
          expect(
            new Set(after.map(({ task }) => task.assignment[field])).size,
          ).toBe(after.length);
        expect(stored(bucket, ...key)).toEqual(originalProof);
        const activeSupervisor = outcome === "commit-hold";
        expect(inspect()).toMatchObject({
          ...owner,
          activeSupervisor,
          effects: pending,
        });

        if (outcome === "ready") {
          const head = fixture.git("rev-parse", "codex/cli-fixture");
          expect(current.workerHolds ?? []).toEqual([]);
          expect(current).toMatchObject({
            ...owner,
            activeSupervisor,
            phase: "ready",
            head,
            readyReceipt: expect.any(String),
            verificationReceipt: current.readyReceipt,
            sessionsStarted: 3,
            spentUsd: "1.125",
            executionLimits: limits(3),
          });
          expect(after.map(({ role, card }) => [role, card])).toEqual([
            ["implementer", "C"],
            ["reviewer", "C"],
            ["reviewer", null],
          ]);
          expect(workerPaths(fixture.store)).toEqual([]);
          expect(fixture.git("show", "-s", "--format=%P", head)).toBe(
            fixture.mainTip,
          );
          expect(head).not.toBe(stoppedHead);
          const verification = {
            ...owner,
            id: current.readyReceipt,
            head,
            candidate: fixture.git("show", "-s", "--format=%T", head),
          };
          expect(evidence(current.readyReceipt)).toMatchObject({
            kind: "ordinary-verification",
            receipt: { verification },
          });
          expectReadyResponses(responses, verification, readyState === null);
          const observed = {
            checkpoint: current,
            refs: fixture.git("show-ref"),
          };
          if (readyState) expect(observed).toEqual(readyState);
          readyState = observed;
        } else {
          if (prelaunch || outcome === "reconciliation-required") {
            for (const result of responses)
              expect(result.data).toMatchObject({
                delivery: { kind: "wait", reason: outcome },
              });
          }
          expect(current.workerHolds ?? []).toEqual(workerHolds);
          for (const result of responses.filter(({ code }) => code === 0))
            expect(result.data.workerHolds ?? []).toEqual(workerHolds);
          expect(current).toMatchObject({
            ...owner,
            activeSupervisor,
            phase,
            head: stoppedState.head,
            sessionsStarted: sessionSlots,
            spentUsd: spent,
            executionLimits: limits(sessionSlots),
            effects: stoppedState.effects,
            readyReceipt: stoppedState.readyReceipt,
            verificationReceipt: stoppedState.verificationReceipt,
          });
          if (pending.length)
            expect(current.remainingRisk).toContain(inspectionRisk);
          expect(after).toEqual(started);
          expect(workerPaths(fixture.store)).toEqual(stoppedWorkers);
          expect(fixture.git("show-ref")).toBe(stoppedRefs);
          expect(report().detail).toEqual(stoppedReport.detail);
          if (modelWrite)
            expect(readFileSync(modelWrite.path, "utf8")).toBe(
              modelWrite.content,
            );
          if (point === "reservation") {
            expect(stored("claim", witness.value.claimId)).toBeNull();
            expect(existsSync(witness.value.path)).toBe(false);
          }
          if (point === "registration")
            expect(
              stored("worker-reservation", witness.value.attemptId),
            ).toEqual(originalReservation);
          if (outcome === "cleanup-hold") {
            expect(
              existsSync(witness.value.reservation.target.worktree.path),
            ).toBe(false);
            const refused = fixture.invoke(
              command("accept", "task", ref, "--receipt", current.readyReceipt),
            );
            expect(refused).toMatchObject({
              code: 1,
              stderr:
                "ai-runner [conflict] This run is not awaiting human acceptance.\n",
            });
          }
        }
        expect(fixture.git("rev-parse", "main")).toBe(fixture.mainTip);
      }
      if (point === "registration") {
        const previousEpoch = checkpoint()?.epochDigest;
        const plain = fixture.invoke(resume, undefined, false);
        expect(plain.code, plain.stderr).toBe(0);
        const lines = plain.data.split("\n");
        expect(lines).toContain(`Delivery checkpoint ${outcome}`);
        expect(lines).toContain(
          `Remaining risk Worker recovery (${outcome}) for card "C", attempt "${witness.value.attemptId}", claim "${witness.value.id}", generation 1.`,
        );
        expectNewEpoch(checkpoint(), previousEpoch);
        expect(fixture.turns()).toEqual(started);
        expect(fixture.git("show-ref")).toBe(stoppedRefs);
      }
    } finally {
      fixture.dispose();
    }
  },
  120_000,
);
