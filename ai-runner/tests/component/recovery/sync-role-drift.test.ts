import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, it } from "vitest";
import type { EffectReservation } from "../../../src/domain/coordination/effects.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { buildCli } from "../../fixtures/cli/workspace.js";
import { approve } from "../../fixtures/delivery/approved.js";
import { refundWorkspace } from "../../fixtures/delivery/refund.js";
import { refundCheckProtocol } from "../../fixtures/target-sync/refund-check-protocol.js";

beforeAll(buildCli, 25_000);

const boundaries = [
  "review-claim",
  "conflict-admission",
  "conflict-start",
  "conflict-projection",
  "conflict-projection-unpriced",
  "conflict-absence-observation",
  "conflict-absence-settlement",
  "conflict-history",
  "conflict-view-foreign",
  "review-projection",
  "review-post-sync",
  "conflict-stop",
  "conflict-result",
  "conflict-exhausted",
] as const;

it.each(boundaries)(
  "applies sync role recovery rules at %s after forward main movement",
  (boundary) => {
    const review = boundary.startsWith("review-");
    const interruption =
      boundary === "conflict-absence-observation"
        ? "observation"
        : boundary === "conflict-absence-settlement"
          ? "settlement"
          : null;
    const foreign = boundary === "conflict-view-foreign";
    const unpriced = boundary === "conflict-projection-unpriced";
    const postSync = boundary === "review-post-sync";
    const exhausted = boundary === "conflict-exhausted";
    const stopped =
      boundary === "conflict-stop" || boundary === "conflict-result";
    using protocol = refundCheckProtocol();
    const fixture = refundWorkspace({
      ...protocol,
      scenario: review ? "sync-clean" : "sync-resolve",
      ...(unpriced ? { pricingFailure: "conflict-timeout" } : {}),
    });
    try {
      // Given an approved task with a recorded card and a pinned main update.
      const draft = JSON.parse(fixture.draft);
      if (exhausted) draft.profile.limits.conflictAttempts = 1;
      const ref = approve(fixture, "task", JSON.stringify(draft));
      const scope = ["task", ref];
      const step = (operation: string, ...flags: string[]) => [
        operation,
        "task",
        "--ref",
        ref,
        "--authorize",
        ...flags,
      ];
      for (const action of ["assign", "check", "review", "record"]) {
        const result = fixture.invoke(
          step(action, ...(action === "record" ? [] : ["--live"])),
        );
        expect(result.code, result.stderr).toBe(0);
      }
      const file = review ? "target.txt" : "refund.cjs";
      writeFileSync(
        join(fixture.repository, file),
        review
          ? "Independent target edit.\n"
          : "module.exports = ({originalCents}) => Math.max(0, originalCents);\n",
      );
      fixture.git("add", file);
      fixture.git("commit", "-m", "Establish initial main for the sync");
      const originalMain = fixture.git("rev-parse", "main");
      if (postSync) {
        for (const action of ["check", "check", "review", "record", "check"]) {
          const result = fixture.invoke(
            step(action, ...(action === "record" ? [] : ["--live"])),
          );
          expect(result.code, result.stderr).toBe(0);
        }
      }
      const task = fixture.git("rev-parse", "codex/cli-fixture");

      // When external Git activity advances main inside the selected role boundary.
      const witness = join(fixture.root, "role-drift.json");
      const setup = join(fixture.root, "setup.mjs");
      const originalSetup = readFileSync(setup, "utf8");
      const preload = new URL(
        "../../fixtures/target-sync/role-drift.mjs",
        import.meta.url,
      );
      appendFileSync(
        setup,
        `import { moveMainAtRoleBoundary } from ${JSON.stringify(preload.href)};\n` +
          `moveMainAtRoleBoundary(${[fixture.repository, exhausted ? "conflict-start" : postSync ? "review-claim" : interruption || unpriced ? "conflict-projection" : boundary, witness, interruption].map((value) => JSON.stringify(value)).join(", ")});\n`,
      );
      const resume = step("execute", "--live", "--resume");
      const interrupted = fixture.invoke(
        postSync ? step("review", "--live") : resume,
      );
      writeFileSync(setup, originalSetup);
      // Then the foreground preserves the old evidence and waits for explicit resume.
      const reservation = JSON.parse(
        readFileSync(witness, "utf8"),
      ) as EffectReservation;
      const newerMain = fixture.git("rev-parse", "main");
      expect(newerMain).not.toBe(originalMain);
      expect(fixture.git("rev-parse", "main^")).toBe(originalMain);
      expect(fixture.git("rev-parse", "codex/cli-fixture")).toBe(task);
      expect(fixture.turns()).toHaveLength(stopped || postSync ? 3 : 2);
      if (reservation.target.kind !== "model") throw Error("Expected model");
      const { attemptId } = reservation.target.assignment;
      const evidence = () => {
        using db = openStorage(fixture.store, "read-only");
        return db.read((tx) => ({
          effect: tx.get("effect", [reservation.id]),
          observation: tx.get("effect-current-observation", [reservation.id]),
          artifacts: tx.get("role-artifacts", [...scope, reservation.id]),
          retired: tx.get("role-artifacts-retired", [...scope, reservation.id]),
          stop: tx.get("runtime-stop", [reservation.id]),
          completion: tx.get("role-result", ["task", attemptId]),
          launch: tx.get("codex-launch", [reservation.id]),
          thread: tx.get("codex-thread", ["task", reservation.id]),
          hold: tx.get("conflict-owner-hold", scope),
          review: tx.all("sync-review"),
          sync: tx.get("sync-head-current", scope),
        }));
      };
      const paused = evidence();
      const interruptedView = interruption
        ? (paused.artifacts as {
            directory: string;
            view: { identity: object };
          } | null)
        : null;
      expect(paused.effect, interrupted.stderr).toMatchObject({
        reservation,
        state: foreign ? "reserved" : stopped ? "observed" : "verified-absent",
      });
      if (interruption) {
        expect(interrupted.code).toBe(1);
        expect(interrupted.stderr).toContain("[store]");
        expect(paused.observation).toMatchObject({
          reservationId: reservation.id,
          owner: reservation.owner,
          target: reservation.target,
          status: "absent",
        });
        expect(paused.artifacts).toMatchObject({
          reservation,
          refusal: true,
          seal: { entries: [] },
        });
        expect(paused.retired).toBeNull();
        expect(existsSync(interruptedView!.directory)).toBe(true);
      } else {
        expect(interrupted.code, interrupted.stderr).toBe(0);
        expect(
          postSync ? interrupted.data : interrupted.data?.delivery,
        ).toMatchObject({
          kind: "wait",
          reason: foreign ? "stale-conflict-input" : "sync-target-moved-again",
        });
      }
      expect(paused.hold).toBeNull();
      if (boundary.endsWith("-projection") || unpriced) {
        expect(paused.artifacts).toBeNull();
        expect(paused.retired).toMatchObject({ reservationId: reservation.id });
      }
      expect(paused.review).toHaveLength(postSync ? 1 : 0);
      if (postSync) expect(paused.sync).toMatchObject({ head: task });
      else expect(paused.sync).toBeNull();
      expect(paused.stop).toEqual(stopped ? expect.any(Object) : null);
      expect(paused.completion).toEqual(
        stopped
          ? expect.objectContaining({ state: "resolution-pending" })
          : null,
      );
      expect(paused.launch).toEqual(stopped ? expect.any(Object) : null);
      expect(paused.thread).toEqual(stopped ? expect.any(Object) : null);
      const before = fixture.cli(["status", "task"]).data;
      expect(before).toMatchObject({
        sessionsStarted: postSync ? 4 : 3,
        spentUsd: stopped || postSync ? "1.125" : "0.750",
        readyReceipt: null,
      });

      const report = fixture.cli(["report", "task"]);
      expect(report.code, report.stderr).toBe(0);
      const verifiedAbsent = !foreign && !stopped;
      const priorCharges = stopped || postSync ? "1.125" : "0.75";
      expect(report.data).toMatchObject({
        executionSpendUsd: foreign ? null : priorCharges,
        knownExecutionSpendUsd: priorCharges,
        detail: {
          coverage: {
            expectedSegments: before.sessionsStarted - Number(verifiedAbsent),
            observedSegments: fixture.turns().length,
          },
        },
      });
      const originalRole = fixture.cli([
        "report",
        "task",
        "--session",
        reservation.target.assignment.sessionId,
      ]);
      expect(originalRole.code, originalRole.stderr).toBe(0);
      expect(originalRole.data.detail.attempts).toHaveLength(1);
      expect(originalRole.data.detail.segments).toHaveLength(
        verifiedAbsent ? 0 : 1,
      );
      expect(report.data.detail.attempts).toHaveLength(before.sessionsStarted);

      // When the owner explicitly resumes against the persisted state.
      const resumed = fixture.invoke(resume);
      // Then the approved limits and remaining evidence govern the new target.
      expect(resumed.code, resumed.stderr).toBe(0);
      if (foreign || exhausted) {
        expect(resumed.data).toMatchObject({
          delivery: {
            kind: "wait",
            reason: foreign ? "reconciliation-required" : "conflict-limit",
          },
          sessionsStarted: 3,
          spentUsd: "0.750",
          readyReceipt: null,
        });
        expect(fixture.turns()).toHaveLength(2);
        expect(evidence()).toEqual(paused);
        if (foreign) {
          expect(paused.retired).toBeNull();
          expect(
            readFileSync(
              join(
                (paused.artifacts as { directory: string }).directory,
                "foreign.txt",
              ),
              "utf8",
            ),
          ).toBe("Keep unsealed contents.\n");
        }
        expect(fixture.git("rev-parse", "codex/cli-fixture")).toBe(task);
        return;
      }
      if (unpriced) {
        expect(resumed.data).toMatchObject({
          delivery: { kind: "wait", reason: "sync-review-unavailable" },
          sessionsStarted: 4,
          spentUsd: null,
          readyReceipt: null,
        });
        expect(fixture.turns()).toHaveLength(3);
        expect(fixture.git("rev-parse", "codex/cli-fixture")).toBe(task);
        const incomplete = fixture.cli(["report", "task"]);
        expect(incomplete.code, incomplete.stderr).toBe(0);
        expect(incomplete.data).toMatchObject({
          executionSpendUsd: null,
          knownExecutionSpendUsd: "0.75",
          detail: {
            coverage: {
              expectedSegments: 3,
              observedSegments: 3,
              attemptsWithoutSegments: 1,
            },
            segments: expect.arrayContaining([
              expect.objectContaining({
                identity: expect.objectContaining({
                  role: "conflict-resolution",
                }),
                usage: expect.objectContaining({ chargeUsd: null }),
              }),
            ]),
          },
        });
        expect(incomplete.data.detail.attempts).toHaveLength(4);
        return;
      }
      const expectedSpend = stopped
        ? "2.25"
        : review && !postSync
          ? "1.5"
          : "1.875";
      expect(
        resumed.data,
        JSON.stringify(resumed.data?.delivery),
      ).toMatchObject({
        phase: "ready",
        sessionsStarted: review && !postSync ? 5 : 6,
        spentUsd: stopped ? "2.250" : review && !postSync ? "1.500" : "1.875",
        executionSpendUsd: expectedSpend,
        knownExecutionSpendUsd: expectedSpend,
        detail: {
          coverage: {
            expectedSegments: fixture.turns().length,
            observedSegments: fixture.turns().length,
          },
        },
      });
      expect(resumed.data.detail.attempts).toHaveLength(
        resumed.data.sessionsStarted,
      );
      expect(fixture.cli(["report", "task"]).data.executionSpendUsd).toBe(
        resumed.data.executionSpendUsd,
      );
      if (verifiedAbsent && !review) {
        const resolver = fixture.cli([
          "report",
          "task",
          "--role",
          "conflict-resolution",
        ]);
        expect(resolver.code, resolver.stderr).toBe(0);
        expect(resolver.data.detail.coverage).toMatchObject({
          expectedSegments: 1,
          observedSegments: 1,
          attemptsWithoutSegments: 1,
        });
        expect(resolver.data.detail.totals.chargeUsd).toBe("0.375");
      }
      expect(
        fixture.git("show", "-s", "--format=%P", "codex/cli-fixture"),
      ).toBe(`${task} ${newerMain}`);
      expect(fixture.git("rev-parse", "main")).toBe(newerMain);
      expect(fixture.git("status", "--porcelain")).toBe("");
      if (interruption) {
        const recovered = evidence();
        expect(recovered.artifacts).toBeNull();
        expect(recovered.retired).toMatchObject({
          reservationId: reservation.id,
          view: interruptedView!.view.identity,
        });
        expect(existsSync(interruptedView!.directory)).toBe(false);
        expect(recovered.observation).toEqual(paused.observation);
        expect(resumed.data.roleArtifactHolds ?? []).toEqual([]);

        // When the owner repeats resume after recovery.
        const repeated = fixture.invoke(resume);
        // Then the ready receipt and original absence are preserved.
        expect(repeated.code, repeated.stderr).toBe(0);
        expect(repeated.data).toMatchObject({
          readyReceipt: resumed.data.readyReceipt,
          sessionsStarted: resumed.data.sessionsStarted,
          delivery: { kind: "wait", reason: "human-acceptance" },
        });
        expect(evidence()).toEqual(recovered);
        expect(fixture.turns()).toHaveLength(5);
      }
      expect(evidence()).toMatchObject({
        effect: paused.effect,
        stop: paused.stop,
        completion: paused.completion,
        hold: null,
        sync: { parents: [task, newerMain] },
      });
    } finally {
      fixture.dispose();
    }
  },
  150_000,
);
