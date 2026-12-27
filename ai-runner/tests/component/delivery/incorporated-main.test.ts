import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { EffectReservation } from "../../../src/domain/coordination/effects.js";
import type { OrdinaryVerificationRecord } from "../../../src/domain/coordination/ordinary-delivery.js";
import type { Run } from "../../../src/infrastructure/sqlite/ledger.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { approve } from "../../fixtures/delivery/approved.js";
import { refundWorkspace } from "../../fixtures/delivery/refund.js";
import { refundCheckProtocol } from "../../fixtures/target-sync/refund-check-protocol.js";

function twoCardWorkspace(
  protocol: ReturnType<typeof refundCheckProtocol>,
  sessions?: number,
) {
  const fixture = refundWorkspace({
    ...protocol,
    ...(sessions === undefined ? {} : { limits: { sessions } }),
    checks: [
      { recipeId: "check-C", scope: "card", cardId: "C" },
      { recipeId: "check-B", scope: "card", cardId: "B" },
      { recipeId: "check-stage", scope: "stage" },
    ],
  });
  const draft = JSON.parse(fixture.draft);
  draft.profile.sync.policy = "merge-pinned-main";
  draft.plan.cards = draft.plan.cards
    .filter(({ id }: { id: string }) => id !== "A")
    .map((card: { id: string; dependsOn: string[] }) =>
      card.id === "B" ? { ...card, dependsOn: ["C"] } : card,
    );
  draft.profile.cards = draft.profile.cards.filter(
    ({ id }: { id: string }) => id !== "A",
  );
  return { ...fixture, draft: JSON.stringify(draft) };
}

it.each([
  { handoff: "ready", target: "first card", crash: true },
  { handoff: "verified", target: "task tip", crash: false },
] as const)(
  "rechecks $handoff evidence when main fast-forwards to the $target",
  ({ handoff, target, crash }) => {
    // given: two locally delivered cards and independently reviewed ordinary verification
    using protocol = refundCheckProtocol();
    const fixture = twoCardWorkspace(protocol);
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const scope = ["task", ref];
      const branch = "codex/cli-fixture";
      const step = (operation: string, ...flags: string[]) => [
        operation,
        "task",
        "--ref",
        ref,
        "--authorize",
        ...flags,
      ];
      const run = (operation: string, ...flags: string[]) => {
        const result = fixture.invoke(step(operation, ...flags));
        expect(result.code, result.stderr).toBe(0);
        return result.data;
      };
      const status = () => fixture.cli(["status", "task"]).data;
      const evidence = (receipt: string) => {
        using db = openStorage(fixture.store, "read-only");
        return db.read((tx) =>
          tx.get<OrdinaryVerificationRecord>("ordinary-verification", [
            receipt,
          ]),
        )!;
      };
      const containers = () =>
        protocol
          .calls()
          .filter(
            ([resource, action]) =>
              resource === "container" && action === "create",
          ).length;
      const reflog = (ref: string) => fixture.git("reflog", "show", ref);
      for (const card of ["C", "B"]) {
        for (const action of ["assign", "check", "review"])
          run(action, "--live");
        run("record");
        expect(fixture.git("log", "-1", "--format=%s", branch)).toBe(
          `Implement ${card}`,
        );
      }
      for (const action of ["check", "review", "verify"]) run(action, "--live");
      if (handoff === "ready") run("ready");
      const original = status();
      expect(original).toMatchObject({
        phase: handoff,
        verificationReceipt: expect.any(String),
        sessionsStarted: 5,
      });
      const previous = evidence(original.verificationReceipt);
      expect(previous.proof.target).toMatchObject({
        mainTip: fixture.mainTip,
        pin: null,
      });
      const initialCheck = previous.proof.records[0]!;
      const checkedContainers = containers();
      const oldTurns = fixture.turns();

      // when: an external fast-forward moves main to an already incorporated commit
      fixture.git(
        "merge",
        "--ff-only",
        target === "first card" ? `${branch}~1` : branch,
      );
      const mainTip = fixture.git("rev-parse", "main");
      expect(mainTip).not.toBe(fixture.mainTip);
      const taskLog = reflog(branch);
      let mainLog = reflog("main");

      // then: the stale handoff is denied before any checker or reviewer runs
      const stale =
        handoff === "ready"
          ? step("accept", "--receipt", original.readyReceipt)
          : step("ready");
      expect(fixture.invoke(stale).code).toBe(1);
      expect(fixture.turns()).toEqual(oldTurns);
      expect(containers()).toBe(checkedContainers);

      // when: the owner explicitly resumes, optionally interrupted after the pin transaction
      const resume = step("execute", "--resume", "--live");
      expect(
        fixture.invoke(resume.filter((flag) => flag !== "--authorize")).code,
      ).toBe(1);
      if (crash) {
        const stopped = fixture.invoke(resume, "target-pin");
        expect(stopped.signal, stopped.stderr).toBe("SIGKILL");
        expect(status()).toMatchObject({
          phase: "checking",
          readyReceipt: null,
        });
        expect(fixture.turns()).toEqual(oldTurns);
        expect(containers()).toBe(checkedContainers);
        expect(fixture.invoke(stale).code).toBe(1);
      }
      const resumed = fixture.invoke(resume);

      // then: a new check and independent reviewer bind the handoff to the new main, with both refs untouched
      expect(resumed.code, resumed.stderr).toBe(0);
      expect(
        resumed.data,
        JSON.stringify(resumed.data?.delivery),
      ).toMatchObject({
        phase: "ready",
        head: original.head,
        readyReceipt: expect.any(String),
        sessionsStarted: 6,
      });
      let current = resumed.data.readyReceipt;
      expect(current).not.toBe(previous.verification.id);
      const next = evidence(current);
      expect(next.verification.candidate).toBe(previous.verification.candidate);
      expect(next.proof.target).toMatchObject({
        taskHead: original.head,
        mainTip,
        pin: { previousMainTip: fixture.mainTip, mainTip },
      });
      expect(next.proof.records).toHaveLength(1);
      expect(next.proof.records[0]).toMatchObject({
        attempt: { target: next.proof.target },
      });
      expect(next.proof.records[0]?.attempt.id).not.toBe(
        initialCheck.attempt.id,
      );
      expect(next.review.review.attemptId).not.toBe(
        previous.review.review.attemptId,
      );
      expect(next.review.review.reviewer).not.toBe(
        previous.review.review.reviewer,
      );
      expect(containers()).toBe(checkedContainers + 2);
      expect(fixture.turns().slice(oldTurns.length)).toMatchObject([
        { role: "reviewer", card: null },
      ]);
      expect(reflog(branch)).toBe(taskLog);
      expect(reflog("main")).toBe(mainLog);
      expect(evidence(previous.verification.id)).toEqual(previous);
      {
        using db = openStorage(fixture.store, "read-only");
        db.read((tx) => {
          expect(tx.all("target-pin-history")).toEqual([
            next.proof.target?.pin,
          ]);
          expect(
            tx.get("verification-retirement", [
              ...scope,
              previous.verification.id,
            ]),
          ).toMatchObject({
            head: original.head,
            evidenceId: next.proof.target?.pin?.id,
            position: {
              currentId: previous.verification.id,
              readyId: original.readyReceipt,
            },
          });
          expect(
            tx.get("step", [...scope, "reviewer", "stage", null]),
          ).toMatchObject({
            generation: 2,
            previousAttemptId: previous.review.review.attemptId,
            status: "completed",
          });
          expect(tx.get("sync-binding", scope)).toBeNull();
          expect(tx.all("sync-head")).toEqual([]);
          expect(tx.get("accepted", scope)).toBeNull();
        });
      }

      // when: main later advances from the first card to the same task tip
      let refreshes = 1;
      if (target === "first card") {
        fixture.git("merge", "--ff-only", branch);
        mainLog = reflog("main");
        expect(fixture.invoke(step("accept", "--receipt", current)).code).toBe(
          1,
        );
        const again = run("execute", "--resume", "--live");

        // then: a second refresh advances the same stage reviewer step and binds new evidence
        expect(again).toMatchObject({
          phase: "ready",
          head: original.head,
          sessionsStarted: 7,
        });
        expect(again.readyReceipt).not.toBe(current);
        expect(again.readyReceipt).not.toBe(previous.verification.id);
        const third = evidence(again.readyReceipt);
        expect(third.proof.target).toMatchObject({
          mainTip: original.head,
          pin: { previousMainTip: mainTip, mainTip: original.head },
        });
        expect(third.proof.records[0]?.attempt.id).not.toBe(
          next.proof.records[0]?.attempt.id,
        );
        expect(third.review.review.attemptId).not.toBe(
          next.review.review.attemptId,
        );
        expect(evidence(current)).toEqual(next);
        {
          using db = openStorage(fixture.store, "read-only");
          db.read((tx) => {
            expect(
              tx.get("step", [...scope, "reviewer", "stage", null]),
            ).toMatchObject({
              generation: 3,
              previousAttemptId: next.review.review.attemptId,
              status: "completed",
            });
            expect(tx.all("sync-head")).toEqual([]);
          });
        }
        expect(fixture.invoke(step("accept", "--receipt", current)).code).toBe(
          1,
        );
        current = again.readyReceipt;
        refreshes++;
      }

      // and: matching restart reuses the handoff, stale acceptance fails, and only the new receipt can be accepted
      const replay = fixture.invoke(resume);
      expect(replay.code, replay.stderr).toBe(0);
      expect(replay.data).toMatchObject({
        phase: "ready",
        readyReceipt: current,
        sessionsStarted: original.sessionsStarted + refreshes,
      });
      expect(
        fixture.invoke(step("accept", "--receipt", previous.verification.id))
          .code,
      ).toBe(1);
      expect(run("accept", "--receipt", current)).toMatchObject({
        kind: "accepted",
        verification: { id: current, head: original.head },
      });
      expect(status()).toMatchObject({
        phase: "accepted",
        readyReceipt: current,
      });
      expect(fixture.turns().slice(oldTurns.length)).toMatchObject(
        Array.from({ length: refreshes }, () => ({
          role: "reviewer",
          card: null,
        })),
      );
      expect(containers()).toBe(checkedContainers + refreshes * 2);
      expect(reflog(branch)).toBe(taskLog);
      expect(reflog("main")).toBe(mainLog);
    } finally {
      fixture.dispose();
    }
  },
  150_000,
);

it.each(["during the check", "after the checked checkpoint"] as const)(
  "keeps the last reviewer session for current main when main advances again %s",
  (timing) => {
    // given: two delivered cards, a ready receipt and one remaining reviewer session
    using protocol = refundCheckProtocol();
    const fixture = twoCardWorkspace(protocol, 6);
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const scope = ["task", ref];
      const branch = "codex/cli-fixture";
      const flags = ["task", "--ref", ref, "--authorize"];
      const live = ["execute", ...flags, "--live"];
      const resume = [...live, "--resume"];
      const original = fixture.invoke(live);
      expect(original.code, original.stderr).toBe(0);
      expect(original.data).toMatchObject({
        phase: "ready",
        sessionsStarted: 5,
        readyReceipt: expect.any(String),
      });
      const oldReceipt = original.data.readyReceipt;
      const taskHead = fixture.git("rev-parse", branch);
      const firstCard = fixture.git("rev-parse", `${branch}~1`);
      const taskLog = fixture.git("reflog", "show", branch);
      const oldTurns = fixture.turns();
      const containers = () =>
        protocol
          .calls()
          .filter(
            ([resource, action]) =>
              resource === "container" && action === "create",
          ).length;
      const checkedContainers = containers();
      const stageChecks = () => {
        using db = openStorage(fixture.store, "read-only");
        return db.read((tx) =>
          tx
            .all<OrdinaryVerificationRecord["proof"]["records"][number]>(
              "ordinary-check",
            )
            .filter(
              ({ attempt }) => attempt.subject.phase === "ordinary-stage",
            ),
        );
      };
      const staleAcceptance = ["accept", ...flags, "--receipt", oldReceipt];
      fixture.git("merge", "--ff-only", firstCard);
      expect(fixture.invoke(staleAcceptance).code).toBe(1);

      // when: main catches up to the task tip during the refresh or after its durable pass
      if (timing === "during the check") {
        protocol.advanceMainDuringProbe(fixture.repository, taskHead);
        const first = fixture.invoke(resume);
        expect(first.code, first.stderr).toBe(0);
        const checkpoint = fixture.cli(["status", "task"]).data;
        expect(checkpoint.sessionsStarted).toBe(5);
        expect(first.data.delivery).toEqual({
          kind: "wait",
          reason: "sync-target-moved-again",
        });
      } else {
        const first = fixture.invoke(resume, "ordinary-check-passed");
        expect(first.signal, first.stderr).toBe("SIGKILL");
        fixture.git("merge", "--ff-only", taskHead);
      }

      // then: the stale pass is retained and the reviewer has not launched
      expect(fixture.git("rev-parse", "main")).toBe(taskHead);
      const mainLog = fixture.git("reflog", "show", "main");
      expect(fixture.cli(["status", "task"]).data).toMatchObject({
        phase: "checked",
        sessionsStarted: 5,
        readyReceipt: null,
      });
      const stalePass = stageChecks().find(
        ({ attempt }) => attempt.target?.mainTip === firstCard,
      );
      expect(stalePass?.execution.receipt.passed).toBe(true);
      expect(fixture.turns()).toEqual(oldTurns);
      expect(containers()).toBe(checkedContainers + 2);

      // when: the owner explicitly resumes against the latest target
      const refreshed = fixture.invoke(resume);

      // then: one new check and one independent review bind the new receipt to that target
      expect(refreshed.code, refreshed.stderr).toBe(0);
      expect(
        refreshed.data,
        JSON.stringify(refreshed.data?.delivery),
      ).toMatchObject({
        phase: "ready",
        head: taskHead,
        readyReceipt: expect.any(String),
        sessionsStarted: 6,
      });
      const receipt = refreshed.data.readyReceipt;
      expect(receipt).not.toBe(oldReceipt);
      {
        using db = openStorage(fixture.store, "read-only");
        db.read((tx) => {
          expect(
            tx.get<OrdinaryVerificationRecord>("ordinary-verification", [
              receipt,
            ])?.proof.target,
          ).toMatchObject({
            taskHead,
            mainTip: taskHead,
            pin: { previousMainTip: firstCard, mainTip: taskHead },
          });
          expect(tx.get("sync-binding", scope)).toBeNull();
          expect(tx.all("sync-head")).toEqual([]);
        });
      }
      expect(stageChecks()).toContainEqual(stalePass);
      expect(stageChecks()).toHaveLength(3);
      expect(containers()).toBe(checkedContainers + 4);
      expect(fixture.turns().slice(oldTurns.length)).toMatchObject([
        { role: "reviewer", card: null },
      ]);
      expect(fixture.invoke(staleAcceptance).code).toBe(1);
      expect(fixture.git("reflog", "show", branch)).toBe(taskLog);
      expect(fixture.git("reflog", "show", "main")).toBe(mainLog);
    } finally {
      fixture.dispose();
    }
  },
  120_000,
);

it("holds the reviewer session without launching or retrying when main moves after reservation", () => {
  // given: main catches up to a ready task, requiring a fresh stage review
  using protocol = refundCheckProtocol();
  const fixture = refundWorkspace({
    ...protocol,
    scenario: "sync-clean",
    preload: new URL(
      "../../fixtures/target-sync/move-main-after-review-reservation.mjs",
      import.meta.url,
    ),
  });
  try {
    const ref = approve(fixture, "task", fixture.draft);
    const live = ["execute", "task", "--ref", ref, "--authorize", "--live"];
    const initial = fixture.invoke(live);
    expect(initial.code, initial.stderr).toBe(0);
    expect(initial.data).toMatchObject({ phase: "ready", sessionsStarted: 3 });
    const turns = fixture.turns();
    expect(turns).toHaveLength(3);
    fixture.git("merge", "--ff-only", "codex/cli-fixture");
    const pin = fixture.git("rev-parse", "main");

    // when: main advances again as the reviewer reservation commits
    const resume = [...live, "--resume"];
    const refused = fixture.invoke(resume);

    // then: the exact reservation survives without a launch or a runtime result
    expect(refused.code, refused.stderr).toBe(1);
    expect(refused.stderr).toContain("model-start-refused");
    const reservation = JSON.parse(
      readFileSync(join(fixture.root, "review-reservation.json"), "utf8"),
    ) as EffectReservation;
    expect(reservation).toMatchObject({
      owner: { runId: "task", planRef: ref },
      target: {
        kind: "model",
        assignment: { role: "reviewer", scope: { kind: "stage" } },
        ordinaryChecks: { target: { taskHead: pin, mainTip: pin } },
      },
    });
    expect(fixture.git("rev-parse", "main^")).toBe(pin);
    const refs = fixture.git("show-ref");
    expect(fixture.turns()).toEqual(turns);
    const custody = () => {
      using db = openStorage(fixture.store, "read-only");
      return db.read((tx) => ({
        sessions: tx.get<Run>("run", ["task"])?.sessionsStarted,
        slot: tx.get("effect", [reservation.id]),
        launch: tx.get("codex-launch", [reservation.id]),
        stop: tx.get("runtime-stop", [reservation.id]),
      }));
    };
    const held = custody();
    expect(held).toMatchObject({
      sessions: 4,
      slot: { state: "reserved", reservation },
      launch: null,
      stop: null,
    });

    // when: the owner resumes with stable refs
    const replay = fixture.invoke(resume);

    // then: reconciliation takes precedence over another reviewer attempt
    expect(replay.code, replay.stderr).toBe(0);
    expect(replay.data).toMatchObject({
      phase: "checked",
      sessionsStarted: 4,
      readyReceipt: null,
      delivery: { kind: "wait", reason: "reconciliation-required" },
    });
    expect(custody()).toEqual(held);
    expect(fixture.turns()).toEqual(turns);
    expect(fixture.git("show-ref")).toBe(refs);
  } finally {
    fixture.dispose();
  }
}, 120_000);

it.each([
  { outcome: "failed", reason: "owner-decision", phase: "paused" },
  {
    outcome: "interrupted",
    reason: "reconciliation-required",
    phase: "checking",
  },
] as const)(
  "keeps the refreshed pin on hold when the ordinary check is $outcome",
  ({ outcome, reason, phase }) => {
    // given: a ready revision and a forward main now at the task tip
    using protocol = refundCheckProtocol();
    const fixture = refundWorkspace({ ...protocol, scenario: "sync-clean" });
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const scope = ["task", ref];
      const branch = "codex/cli-fixture";
      const live = ["execute", "task", "--ref", ref, "--authorize", "--live"];
      const initial = fixture.invoke(live);
      expect(initial.code, initial.stderr).toBe(0);
      expect(initial.data).toMatchObject({
        phase: "ready",
        readyReceipt: expect.any(String),
      });
      fixture.git("merge", "--ff-only", branch);
      const refs = fixture.git("show-ref");
      const resume = [...live, "--resume"];

      // when: the refreshed stage checker fails or the foreground stops after recording its start
      if (outcome === "failed") {
        protocol.failProbe();
        const failed = fixture.invoke(resume);
        expect(failed.code, failed.stderr).toBe(0);
        expect(failed.data.delivery).toEqual({ kind: "wait", reason });
      } else {
        const stopped = fixture.invoke(resume, "ordinary-check-start");
        expect(stopped.signal, stopped.stderr).toBe("SIGKILL");
      }
      const readCheckState = () => {
        using db = openStorage(fixture.store, "read-only");
        return db.read((tx) => ({
          gate: tx.get<OrdinaryVerificationRecord["proof"]["gate"]>(
            "ordinary-gate",
            [fixture.repository, ...scope, null],
          ),
          holds: tx.get("holds", scope),
          checks: tx.all("ordinary-check"),
        }));
      };
      const original = readCheckState();
      if (outcome === "failed") {
        expect(original.gate?.failures).toHaveLength(1);
        expect(original.gate?.pending).toEqual([]);
        expect(original.holds).toMatchObject({ checker: null });
        expect(original.checks).toContainEqual(
          expect.objectContaining({
            execution: expect.objectContaining({
              receipt: expect.objectContaining({ passed: false }),
            }),
          }),
        );
      } else {
        expect(original.gate?.pending).toHaveLength(1);
        expect(original.holds).toMatchObject({
          checker: {
            attemptId: original.gate?.pending[0]?.id,
            state: "executing",
          },
        });
      }
      const opened = protocol
        .calls()
        .filter(
          ([resource, action]) =>
            resource === "container" && action === "create",
        ).length;

      // then: explicit matching resume cannot replace the held evidence or run a reviewer
      const replay = fixture.invoke(resume);
      expect(replay.code, replay.stderr).toBe(0);
      expect(replay.data).toMatchObject({
        phase,
        readyReceipt: null,
        delivery: { kind: "wait", reason },
      });
      expect(readCheckState()).toEqual(original);
      expect(fixture.turns()).toHaveLength(3);
      expect(
        protocol
          .calls()
          .filter(
            ([resource, action]) =>
              resource === "container" && action === "create",
          ),
      ).toHaveLength(opened);
      expect(fixture.git("show-ref")).toBe(refs);
    } finally {
      fixture.dispose();
    }
  },
  120_000,
);

it("recovers a checkpoint whose older pin update cleared only the ready receipt", () => {
  // given: an ordinary handoff and a forward main now at the task tip
  using protocol = refundCheckProtocol();
  const fixture = refundWorkspace({ ...protocol, scenario: "sync-clean" });
  try {
    const ref = approve(fixture, "task", fixture.draft);
    const scope = ["task", ref];
    const live = ["execute", "task", "--ref", ref, "--authorize", "--live"];
    const initial = fixture.invoke(live);
    expect(initial.code, initial.stderr).toBe(0);
    expect(initial.data).toMatchObject({
      phase: "ready",
      readyReceipt: expect.any(String),
    });
    fixture.git("merge", "--ff-only", "codex/cli-fixture");
    const cursor = initial.data.readyReceipt;
    const reviewerStep = [...scope, "reviewer", "stage", null];
    using db = openStorage(fixture.store, "existing");
    const previous = db.read((tx) => ({
      check: tx.get("ordinary-subject", scope),
      review: tx.get("review-subject", scope),
      reviewer: tx.get("step", reviewerStep),
    }));
    const resume = [...live, "--resume"];
    const pinned = fixture.invoke(resume, "target-pin");
    expect(pinned.signal, pinned.stderr).toBe("SIGKILL");

    // and: restore the active pointers an older runner retained in its pin transaction
    expect(
      db.write((tx) => {
        const run = tx.get<Run>("run", ["task"]);
        tx.put("run", ["task"], { ...run, phase: "ready" });
        tx.put("ordinary-subject", scope, previous.check);
        tx.put("review-subject", scope, previous.review);
        tx.put("step", reviewerStep, previous.reviewer);
        tx.put("verification-position", scope, {
          currentId: cursor,
          readyId: null,
        });
        tx.delete("verification-retirement", [...scope, cursor]);
      }),
    ).toBe("recorded");
    expect(fixture.cli(["status", "task"]).data).toMatchObject({
      phase: "ready",
      readyReceipt: null,
      verificationReceipt: cursor,
    });

    // when: the owner resumes the old checkpoint with the same pin and branch
    const result = fixture.invoke(resume);

    // then: fresh verification and independent review replace the obsolete position
    expect(result.code, result.stderr).toBe(0);
    expect(result.data, JSON.stringify(result.data?.delivery)).toMatchObject({
      phase: "ready",
      readyReceipt: expect.any(String),
      sessionsStarted: 4,
      head: initial.data.head,
    });
    expect(result.data.readyReceipt).not.toBe(cursor);
    db.read((tx) => {
      const [pin] = tx.all("target-pin-history");
      expect(tx.all("target-pin-history")).toHaveLength(1);
      const verification = tx.get<OrdinaryVerificationRecord>(
        "ordinary-verification",
        [result.data.readyReceipt],
      );
      expect(verification?.proof.target?.pin).toEqual(pin);
      expect(tx.all("sync-head")).toEqual([]);
    });
  } finally {
    fixture.dispose();
  }
}, 120_000);
