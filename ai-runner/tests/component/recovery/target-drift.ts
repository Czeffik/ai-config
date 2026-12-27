import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import type { TargetPin } from "../../../src/domain/conflicts/target.js";
import type { OrdinaryVerificationRecord } from "../../../src/domain/coordination/ordinary-delivery.js";
import type { RoleCompletionIntent } from "../../../src/domain/coordination/roles.js";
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
  recordCard,
} from "../../fixtures/recovery/workspace.js";

function syncEvidence(store: string, reservationId: string) {
  using db = openStorage(store, "read-only");
  return db.read((tx) => ({
    writerExit: tx.get("sync-ref-writer-exited", [reservationId]),
    sync: tx.get("sync-head-by-effect", [reservationId]),
    checks: tx.all("sync-check"),
    reviews: tx.all("sync-review"),
  }));
}

function expectFreshSyncReceipts(
  proof: ReturnType<typeof syncEvidence>,
  stopped: ReturnType<typeof syncEvidence>,
  {
    merged,
    main,
    mergeTree,
  }: { merged: string; main: string; mergeTree: string },
) {
  expect(proof.checks).toHaveLength(2);
  expect(proof.reviews).toHaveLength(2);
  expect(proof.checks).toContainEqual(stopped.checks[0]);
  expect(proof.reviews).toContainEqual(stopped.reviews[0]);
  const binding = expect.objectContaining({ taskHead: merged, mainTip: main });
  expect(proof.checks).toContainEqual(
    expect.objectContaining({
      attempt: expect.objectContaining({
        subject: expect.objectContaining({
          phase: "post-sync",
          tree: mergeTree,
          binding,
        }),
      }),
    }),
  );
  expect(proof.reviews).toContainEqual(
    expect.objectContaining({
      approval: expect.objectContaining({ purpose: "post-sync", binding }),
    }),
  );
}

it.skipIf(!hasRecoveryImage)(
  "incorporates the first run on fixture main and recovers the second run's exact task-side merge",
  async () => {
    // given: two approved behaviors on separate task refs and a foreign linked checkout
    const fixture = recoveryWorkspace("sync-resolve");
    try {
      const foreign = join(fixture.root, "foreign");
      fixture.git("worktree", "add", "-b", "foreign", foreign, fixture.mainTip);
      fixture.git(
        "worktree",
        "lock",
        "--reason",
        "Unrelated private work",
        foreign,
      );
      const note = join(foreign, "owner.txt");
      writeFileSync(note, "Unrelated untracked work\n");
      fixture.control({ clamp: true });
      const floor = approve(fixture, "floor", await fixture.floorDraft());
      const ref = approve(fixture, "task", fixture.draft);

      const first = fixture.invoke(
        command("execute", "floor", floor, "--live"),
      );
      expect(first.code, first.stderr).toBe(0);
      expect(first.data, JSON.stringify(first.data)).toMatchObject({
        phase: "ready",
        sessionsStarted: 3,
      });
      const live = command("execute", "task", ref, "--live");
      const taskParent = recordCard(fixture, "task", ref);
      expect(fixture.git("rev-parse", "main")).toBe(fixture.mainTip);

      // when: the external fixture fast-forwards main and adds a mandatory floor assertion
      fixture.git("merge", "--ff-only", "codex/refund-floor");
      const probe = join(fixture.repository, "probe.cjs");
      writeFileSync(
        probe,
        readFileSync(probe, "utf8") +
          "if (refund({originalCents:100,deductionCents:200}) !== 0) process.exit(7);\n",
      );
      fixture.git("add", "probe.cjs");
      fixture.git("commit", "-m", "Exercise the incorporated refund floor");
      const main = fixture.git("rev-parse", "main");
      const sourceStatus = fixture.git("status", "--porcelain");
      const sourceIndex = fixture.git("write-tree");
      const foreignRef = fixture.git("rev-parse", "foreign");
      const resume = [...live, "--resume"];
      const crash = fixture.invoke(resume, "merge-written");
      expect(crash.signal, crash.stderr).toBe("SIGKILL");
      const { bucket, value: reservation } = fixture.interruption();
      expect(bucket).toBe("sync-ref-writer-exited");
      const merged = fixture.git("rev-parse", "codex/cli-fixture");
      const mergeTree = fixture.git("show", "-s", "--format=%T", merged);
      const parents = [taskParent, main];
      const refsAfterMerge = fixture.git("show-ref");
      const { owner, status, inspect, evidence, checkpoint } = recoveryReads(
        fixture,
        "task",
        ref,
      );
      expect(merged).not.toBe(taskParent);
      expect(fixture.git("show", "-s", "--format=%P", merged)).toBe(
        parents.join(" "),
      );
      expect(reservation).toMatchObject({
        owner,
        target: {
          kind: "sync",
          update: { commit: merged, tree: mergeTree, parents },
        },
      });

      const stopped = syncEvidence(fixture.store, reservation.id);
      const before = status();
      const budget = { budget: "available", budgetUsd: "10", sessionLimit: 12 };
      expect(before).toMatchObject({
        ...owner,
        phase: "reviewed",
        head: taskParent,
        readyReceipt: null,
        sessionsStarted: 4,
        spentUsd: "1.500",
        executionLimits: { ...budget, sessionsRemaining: 8 },
      });
      expect(inspect()).toMatchObject({
        ...owner,
        effects: [{ id: reservation.id, kind: "sync", state: "executing" }],
      });
      expect(stopped).toMatchObject({
        writerExit: reservation,
        sync: null,
        checks: [
          expect.objectContaining({
            attempt: expect.objectContaining({
              subject: expect.objectContaining({ phase: "pre-sync" }),
            }),
          }),
        ],
        reviews: [
          expect.objectContaining({
            approval: expect.objectContaining({ purpose: "pre-sync" }),
          }),
        ],
      });
      const stoppedTurns = fixture.turns();

      // then: the first new foreground verifies the original merge and the next reuses its handoff
      let ready: ReturnType<typeof status> | null = null;
      let settled: ReturnType<typeof syncEvidence> | null = null;
      for (let reopen = 0; reopen < 2; reopen += 1) {
        const previousEpoch = checkpoint()?.epochDigest;
        const responses = await competeForRecovery(fixture, resume);
        expectNewEpoch(checkpoint(), previousEpoch);
        const proof = syncEvidence(fixture.store, reservation.id);
        const current = status();
        expect(current).toMatchObject({
          ...owner,
          activeSupervisor: false,
          phase: "ready",
          head: merged,
          readyReceipt: expect.any(String),
          verificationReceipt: current.readyReceipt,
          sessionsStarted: 5,
          spentUsd: "1.875",
          executionLimits: { ...budget, sessionsRemaining: 7 },
        });
        expect(
          current.effects.filter(
            ({ target }: { target: string }) => target === "sync",
          ),
        ).toEqual([{ id: reservation.id, target: "sync", state: "observed" }]);
        expect(inspect()).toMatchObject({
          ...owner,
          activeSupervisor: false,
          effects: [],
        });
        expect(proof.writerExit).toEqual(reservation);
        expect(proof.sync).toMatchObject({
          owner,
          reservationId: reservation.id,
          head: merged,
          candidate: mergeTree,
          parents,
        });
        expect(fixture.git("show-ref")).toBe(refsAfterMerge);
        expect(fixture.turns().slice(0, stoppedTurns.length)).toEqual(
          stoppedTurns,
        );
        expect(fixture.turns()).toHaveLength(stoppedTurns.length + 1);
        const verification = {
          ...owner,
          id: current.readyReceipt,
          head: merged,
          candidate: mergeTree,
        };
        expect(evidence(current.readyReceipt)).toMatchObject({
          kind: "synced-verification",
          receipt: { verification },
        });
        expectReadyResponses(responses, verification, ready === null);
        if (ready) {
          expect(current).toEqual(ready);
          expect(proof).toEqual(settled);
        } else {
          expectFreshSyncReceipts(proof, stopped, { merged, main, mergeTree });
          ready = current;
          settled = proof;
        }
      }
      const resolver = fixture
        .turns()
        .filter(({ role }) => role === "conflict-resolution");
      expect(resolver).toHaveLength(1);
      expect(resolver[0].task.binding).toMatchObject({
        taskHead: taskParent,
        mainTip: main,
      });
      expect(JSON.stringify(resolver[0].task)).toContain("refund.cjs");
      const refund = runInNewContext(
        fixture.git("show", `${merged}:refund.cjs`),
        {
          module: { exports: {} },
        },
      );
      expect(refund({ originalCents: 12_500, deductionCents: 2_500 })).toBe(
        10_000,
      );
      expect(refund({ originalCents: 100, deductionCents: 200 })).toBe(0);
      expect(fixture.git("rev-parse", "main")).toBe(main);
      expect(fixture.git("rev-parse", "codex/refund-floor")).toBe(
        first.data.head,
      );
      expect(fixture.git("symbolic-ref", "--short", "HEAD")).toBe("main");
      expect(fixture.git("status", "--porcelain")).toBe(sourceStatus);
      expect(fixture.git("write-tree")).toBe(sourceIndex);
      expect(fixture.git("rev-parse", "foreign")).toBe(foreignRef);
      expect(fixture.git("worktree", "list", "--porcelain")).toContain(
        "locked Unrelated private work",
      );
      expect(readFileSync(note, "utf8")).toBe("Unrelated untracked work\n");
    } finally {
      fixture.dispose();
    }
  },
  150_000,
);

const heldTargets = {
  moved: {
    reason: "sync-review-needs-owner",
    phase: "checked",
    sessions: 4,
    spent: "1.500",
  },
  ambiguous: {
    reason: "hold-for-owner",
    phase: "paused",
    sessions: 3,
    spent: "1.125",
  },
  exhausted: {
    reason: "conflict-limit",
    phase: "checking",
    sessions: 3,
    spent: "1.125",
  },
} as const;

type HeldTarget = keyof typeof heldTargets;
type Workspace = ReturnType<typeof recoveryWorkspace>;

function expectHeldTarget(
  fixture: Workspace,
  kind: HeldTarget,
  ref: string,
  initial: {
    head: string;
    sessionsStarted: number;
    readyReceipt: string | null;
    verificationReceipt: string | null;
    effects: { id: string; target: string; state: string }[];
  },
  target: string,
  result: ReturnType<Workspace["invoke"]>,
  priorVerification: OrdinaryVerificationRecord | null,
) {
  const { owner, status, inspect } = recoveryReads(fixture, "task", ref);
  const expected = heldTargets[kind];
  const current = status();
  const projection = {
    ...owner,
    activeSupervisor: false,
    phase: expected.phase,
    head: initial.head,
    readyReceipt: null,
    verificationReceipt: null,
    sessionsStarted: expected.sessions,
    spentUsd: expected.spent,
    executionLimits: {
      budget: "available",
      budgetUsd: "10",
      sessionLimit: 12,
      sessionsRemaining: 12 - expected.sessions,
    },
  };
  expect(result).toMatchObject({
    code: 0,
    signal: null,
    stderr: "",
    data: {
      ...projection,
      delivery: { kind: "wait", reason: expected.reason },
    },
  });
  expect(current).toMatchObject(projection);
  expect(current.workerHolds ?? []).toEqual([]);
  expect(fixture.git("rev-parse", "codex/cli-fixture")).toBe(initial.head);
  expect(inspect()).toMatchObject({
    ...owner,
    activeSupervisor: false,
    effects: [],
  });

  const turns = fixture.turns();
  expect(turns).toHaveLength(expected.sessions);
  expect(turns.slice(initial.sessionsStarted)).toHaveLength(
    kind === "exhausted" ? 0 : 1,
  );
  const scope = [owner.runId, ref];
  using db = openStorage(fixture.store, "read-only");
  const evidence = db.read((tx) => ({
    pin: tx.get<TargetPin>("target-pin", scope),
    position: tx.get("verification-position", scope),
    merged: tx.get("sync-head-current", scope),
    hold: tx.get("conflict-owner-hold", scope),
    count: tx.get("conflict-count", [owner.runId]),
    reservations: tx.all("conflict-reservation"),
    checks: tx.all("sync-check"),
    reviews: tx.all("sync-review"),
  }));
  const binding = { taskHead: initial.head, mainTip: target };
  expect(evidence.pin).toMatchObject({
    owner,
    ...binding,
    taskRef: "refs/heads/codex/cli-fixture",
  });
  expect(evidence.position).toEqual({ currentId: null, readyId: null });
  expect(evidence.merged).toBeNull();
  expect(evidence.reviews).toEqual([]);
  if (initial.verificationReceipt) {
    const id = initial.verificationReceipt;
    expect(priorVerification).toMatchObject({
      verification: { ...owner, id, head: initial.head },
    });
    db.read((tx) => {
      expect(tx.get("ordinary-verification", [id])).toEqual(priorVerification);
      expect(tx.get("verification-retirement", [...scope, id])).toEqual({
        head: initial.head,
        evidenceId: evidence.pin?.id,
        position: { currentId: id, readyId: initial.readyReceipt },
      });
    });
  }

  const priorEffectIds = new Set(initial.effects.map(({ id }) => id));
  expect(
    current.effects.filter(({ id }: { id: string }) => priorEffectIds.has(id)),
  ).toEqual(initial.effects);
  const newEffects = current.effects.filter(
    ({ id }: { id: string }) => !priorEffectIds.has(id),
  );
  if (kind === "exhausted") {
    const plan = fixture.cli(["plan", "task"]);
    expect(plan).toMatchObject({
      code: 0,
      data: {
        runId: "task",
        planRef: ref,
        profile: { limits: { conflictAttempts: 0 } },
      },
    });
    expect(current.effects).toEqual(initial.effects);
    expect(current.taskHold).toBeNull();
    expect(evidence).toMatchObject({
      hold: null,
      count: null,
      checks: [],
      reservations: [],
    });
  } else {
    const turn = turns.at(-1)!;
    const attemptId =
      kind === "moved"
        ? turn.task.assignment.attemptId
        : turn.task.binding.attemptId;
    const stopped = db.read((tx) =>
      tx.get<RoleCompletionIntent>("role-result", [owner.runId, attemptId]),
    );
    expect(stopped).toMatchObject({
      state: "failed",
      evidence: {
        observation: {
          assignment: {
            ...owner,
            role: kind === "moved" ? "reviewer" : "conflict-resolution",
            attemptId,
          },
          exit: "stopped",
          result: {
            kind: "failed",
            reason:
              kind === "moved"
                ? "sync-review-output-unverified"
                : "hold-for-owner",
          },
        },
      },
    });
    const observation = stopped!.evidence.observation;
    expect(newEffects).toEqual([
      { id: observation.reservationId, target: "model", state: "observed" },
    ]);

    if (kind === "moved") {
      expect(turn.task).toMatchObject({
        purpose: "pre-sync",
        parents: [initial.head, target],
      });
      expect(current.taskHold).toBeNull();
      expect(evidence).toMatchObject({
        hold: null,
        count: null,
        reservations: [],
      });
      expect(evidence.checks).toMatchObject([
        {
          attempt: { subject: { phase: "pre-sync", binding } },
          execution: { receipt: { passed: true } },
        },
      ]);
    } else {
      const hold = current.taskHold;
      expect(hold).toMatchObject({
        owner,
        binding,
        reason: "resolver-question",
        question: {
          text: "Which refund rule applies?",
          consequences: "The task and main rules differ.",
          recommendation: "Keep the approved deduction.",
        },
        stop: {
          attemptId,
          reservationId: observation.reservationId,
          observationId: observation.observationId,
        },
      });
      expect(evidence).toMatchObject({ hold, count: 1, checks: [] });
      expect(evidence.reservations).toHaveLength(1);
      expect(fixture.cli(["evidence", "task", hold.eventId])).toMatchObject({
        code: 0,
        data: {
          ...owner,
          id: hold.eventId,
          kind: "conflict-owner-hold",
          evidence: hold,
        },
      });
    }
  }

  if (initial.readyReceipt) {
    const stale = fixture.invoke(
      command("accept", "task", ref, "--receipt", initial.readyReceipt),
    );
    expect(stale).toMatchObject({
      code: 1,
      stderr:
        "ai-runner [conflict] This run is not awaiting human acceptance.\n",
    });
  }
}

const variants = [
  { scenario: "sync-clean", outcome: "clean", resolves: 0 },
  { scenario: "sync-clean", outcome: "moved", resolves: 0 },
  { scenario: "sync-resolve", outcome: "conflicted ready", resolves: 1 },
  { scenario: "sync-resolve", outcome: "conflicted verified", resolves: 1 },
  { scenario: "sync-conflict", outcome: "ambiguous", resolves: 1 },
  { scenario: "sync-conflict", outcome: "exhausted", resolves: 0 },
] as const;

it.skipIf(!hasRecoveryImage).each(variants)(
  "handles $outcome target state without a speculative merge or extra resolver",
  async ({ scenario, outcome, resolves }) => {
    // given: an exact handoff before the fixture advances local main
    const fixture = recoveryWorkspace(scenario);
    try {
      const draft = JSON.parse(fixture.draft);
      if (outcome === "exhausted") draft.profile.limits.conflictAttempts = 0;
      const ref = approve(fixture, "task", JSON.stringify(draft));
      const live = command("execute", "task", ref, "--live");
      const conflicted =
        outcome === "conflicted ready" || outcome === "conflicted verified";
      if (outcome === "conflicted verified") {
        recordCard(fixture, "task", ref);
        for (const step of ["check", "review", "verify"]) {
          const advanced = fixture.invoke(command(step, "task", ref, "--live"));
          expect(advanced.code, advanced.stderr).toBe(0);
        }
      } else if (outcome === "ambiguous") {
        recordCard(fixture, "task", ref);
      } else {
        const ready = fixture.invoke(live);
        expect(ready.code, ready.stderr).toBe(0);
      }
      const initial = fixture.cli(["status", "task"]).data;
      expect(initial.head).toMatch(/^[a-f0-9]{40}$/);
      if (outcome === "conflicted verified")
        expect(initial.phase).toBe("verified");
      else if (outcome !== "ambiguous") expect(initial.phase).toBe("ready");
      if (outcome === "moved" || outcome === "exhausted") {
        expect(initial.readyReceipt).toMatch(/\S/);
        expect(initial.verificationReceipt).toBe(initial.readyReceipt);
      }
      const priorReceipt = initial.readyReceipt ?? initial.verificationReceipt;
      const priorVerification = priorReceipt
        ? recoveryReads(
            fixture,
            "task",
            ref,
          ).stored<OrdinaryVerificationRecord>(
            "ordinary-verification",
            priorReceipt,
          )
        : null;
      const path = scenario === "sync-clean" ? "target.txt" : "refund.cjs";
      const file =
        scenario === "sync-clean"
          ? "Independent target edit.\n"
          : conflicted
            ? "module.exports = ({originalCents}) => Math.max(0, originalCents);\n"
            : "module.exports = ({originalCents}) => originalCents * 2;\n";
      writeFileSync(join(fixture.repository, path), file);
      fixture.git("add", path);
      if (conflicted) {
        const probe = join(fixture.repository, "probe.cjs");
        writeFileSync(
          probe,
          readFileSync(probe, "utf8") +
            "if (refund({originalCents:100,deductionCents:200}) !== 0) process.exit(7);\n",
        );
        fixture.git("add", "probe.cjs");
      }
      fixture.git("commit", "-m", "External target decision");
      const target = fixture.git("rev-parse", "main");
      if (outcome === "moved") fixture.control({ moveMainDuringReview: true });
      if (conflicted) {
        for (const step of ["assign", "review", "fix"]) {
          const denied = fixture.invoke(command(step, "task", ref, "--live"));
          expect(denied.stderr).toContain(
            "The current checkpoint does not admit that operation",
          );
        }
        const premature = fixture.invoke(
          command("accept", "task", ref, "--receipt", priorReceipt),
        );
        expect(premature.stderr).toContain(
          "This run is not awaiting human acceptance",
        );
        expect(fixture.turns()).toHaveLength(3);
      }

      // when: the runner tries to advance using the approved policy and limits
      const resume = [...live, "--resume"];
      const result =
        outcome === "moved"
          ? await fixture.moveTargetDuringReview(resume, (parents) => {
              expect(parents).toEqual([initial.head, target]);
              writeFileSync(
                join(fixture.repository, "during-review.txt"),
                "External target movement.\n",
              );
              fixture.git("add", "during-review.txt");
              fixture.git(
                "commit",
                "-m",
                "Advance main during the bound review",
              );
            })
          : fixture.invoke(resume);
      const status = fixture.cli(["status", "task"]).data;
      const tip = fixture.git("rev-parse", "main");

      // then: the approved change either has exact parents or remains held with the old task tip
      expect(
        fixture.turns().filter(({ role }) => role === "conflict-resolution"),
        result.stderr,
      ).toHaveLength(resolves);
      if (outcome === "clean" || conflicted) {
        expect(result.code, result.stderr).toBe(0);
        expect(status).toMatchObject({
          phase: "ready",
          sessionsStarted: outcome === "clean" ? 5 : 6,
        });
        expect(
          fixture.git("show", "-s", "--format=%P", "codex/cli-fixture"),
        ).toBe(`${initial.head} ${target}`);
        expect(status.readyReceipt).not.toBe(priorReceipt);
        const stale = fixture.invoke(
          command("accept", "task", ref, "--receipt", priorReceipt),
        );
        expect(stale.code, stale.stderr).toBe(1);
        expect(fixture.cli(["status", "task"]).data.phase).toBe("ready");
      } else if (
        outcome === "moved" ||
        outcome === "ambiguous" ||
        outcome === "exhausted"
      ) {
        expectHeldTarget(
          fixture,
          outcome,
          ref,
          initial,
          target,
          result,
          priorVerification,
        );
      }
      if (outcome === "moved") {
        expect(tip).not.toBe(target);
        expect(fixture.git("rev-parse", "main^")).toBe(target);
      } else expect(tip).toBe(target);
      expect(fixture.git("status", "--porcelain")).toBe("");
    } finally {
      fixture.dispose();
    }
  },
  120_000,
);
