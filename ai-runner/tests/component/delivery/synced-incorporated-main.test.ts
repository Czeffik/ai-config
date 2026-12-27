import { beforeAll, expect, it } from "vitest";
import type { SyncedVerificationRecord } from "../../../src/domain/conflicts/sync.js";
import type { SyncReviewApproval } from "../../../src/domain/coordination/roles.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { buildCli } from "../../fixtures/cli/workspace.js";
import { approve } from "../../fixtures/delivery/approved.js";
import { refundWorkspace } from "../../fixtures/delivery/refund.js";
import { refundCheckProtocol } from "../../fixtures/target-sync/refund-check-protocol.js";

beforeAll(buildCli, 25_000);

function recheckSyncedHandoff(
  followup: "matching replay" | "subsequent main advance" | "blocking review",
) {
  // given: an independently verified task-side merge from a divergent main
  using protocol = refundCheckProtocol();
  const fixture = refundWorkspace({
    ...protocol,
    scenario:
      followup === "blocking review" ? "sync-refreshed-blocker" : "sync-clean",
  });
  try {
    const ref = approve(fixture, "task", fixture.draft);
    const live = ["execute", "task", "--ref", ref, "--authorize", "--live"];
    const resume = [...live, "--resume"];
    const first = fixture.invoke(live);
    expect(first.code, first.stderr).toBe(0);
    fixture.git("commit", "--allow-empty", "-m", "Advance divergent main");
    const oldMain = fixture.git("rev-parse", "main");
    const synced = fixture.invoke(resume);
    expect(synced.code, synced.stderr).toBe(0);
    expect(synced.data).toMatchObject({
      phase: "ready",
      readyReceipt: expect.any(String),
      sessionsStarted: 5,
    });
    const branch = "codex/cli-fixture";
    const head = synced.data.head;
    const parents = `${first.data.head} ${oldMain}`;
    expect(fixture.git("show", "-s", "--format=%P", branch)).toBe(parents);
    const evidence = (id: string) => {
      using db = openStorage(fixture.store, "read-only");
      return db.read((tx) =>
        tx.get<SyncedVerificationRecord>("synced-verification", [id]),
      )!;
    };
    const previous = evidence(synced.data.readyReceipt);
    const accepts = (receipt: string) =>
      fixture.invoke([
        "accept",
        "task",
        "--ref",
        ref,
        "--authorize",
        "--receipt",
        receipt,
      ]);
    const containers = () =>
      protocol
        .calls()
        .filter(
          ([object, action]) => object === "container" && action === "create",
        ).length;
    const started = containers();
    const turns = fixture.turns();

    // when: main fast-forwards to the exact recorded merge and the foreground stops after recording its pin
    fixture.git("merge", "--ff-only", branch);
    const refs = fixture.git("show-ref");
    const taskLog = fixture.git("reflog", "show", branch);
    expect(accepts(previous.verification.id).code).toBe(1);
    const pinned = fixture.invoke(resume, "target-pin");
    expect(pinned.signal, pinned.stderr).toBe("SIGKILL");
    expect(containers()).toBe(started);
    expect(fixture.turns()).toEqual(turns);
    const expectRetirement = (record: SyncedVerificationRecord) => {
      const { id, head } = record.verification;
      expect(fixture.cli(["status", "task"]).data).toMatchObject({
        phase: "checking",
        head,
        verificationReceipt: null,
        readyReceipt: null,
      });
      using db = openStorage(fixture.store, "read-only");
      const scope = ["task", ref];
      db.read((tx) => {
        expect(tx.get("verification-position", scope)).toEqual({
          currentId: null,
          readyId: null,
        });
        const pin = tx.get<{ id: string }>("target-pin", scope);
        expect(pin).toMatchObject({ id: expect.any(String), taskHead: head });
        expect(tx.get("verification-retirement", [...scope, id])).toEqual({
          position: { currentId: id, readyId: id },
          head,
          evidenceId: pin?.id,
        });
      });
      expect(evidence(id)).toEqual(record);
    };
    expectRetirement(previous);
    const refreshed = fixture.invoke(resume);

    if (followup === "blocking review") {
      // then: every walkthrough identifies the durably stopped review of the refreshed pin
      using db = openStorage(fixture.store);
      const scope = ["task", ref];
      const pin = db.read((tx) => tx.get<{ id: string }>("target-pin", scope))!;
      const currentKey = [...scope, "post-sync", pin.id];
      const priorKey = [
        ...scope,
        "post-sync",
        previous.evidence.syncHead!.receipt!.id,
      ];
      const slot = db.read((tx) =>
        tx.get<SyncReviewApproval>("sync-review-slot", currentKey),
      )!;
      const original = db.read((tx) =>
        tx.get<SyncReviewApproval>("sync-review-slot", priorKey),
      )!;
      const receiptId = slot.assignment.reviewId!;
      expect(receiptId).not.toBe(original.assignment.reviewId);
      const finding = {
        id: "refund-coverage",
        receiptId,
        candidate: previous.verification.candidate,
        priority: "should-fix",
        location: "refund.cjs:1",
        impact: "Refund deductions need explicit coverage.",
        evidence: ["Checked refund candidate"],
        resolution: "Record the deduction rule.",
      };
      for (const walkthrough of [
        refreshed,
        fixture.cli(["status", "task"]),
        fixture.cli(["resume", "task"]),
      ]) {
        expect(walkthrough.code, walkthrough.stderr).toBe(0);
        expect(walkthrough.data).toMatchObject({
          phase: "paused",
          head,
          verificationReceipt: null,
          readyReceipt: null,
          sessionsStarted: 6,
          findings: [finding],
        });
      }
      const text = fixture.cli(["status", "task"], undefined, false).stdout;
      expect(text).toContain(receiptId);
      expect(text).toContain(finding.impact);
      const readReview = fixture.cli(["evidence", "task", receiptId]);
      expect(readReview.code, readReview.stderr).toBe(0);
      expect(readReview.stdout).toContain("Checked refund candidate");
      expect(accepts(previous.verification.id).code).toBe(1);
      expect(evidence(previous.verification.id)).toEqual(previous);
      expect(fixture.git("show-ref")).toBe(refs);
      expect(fixture.git("reflog", "show", branch)).toBe(taskLog);

      // A stopped review with a different binding cannot describe the current pause.
      expect(
        db.write((tx) => {
          tx.put("sync-review-slot", currentKey, {
            ...slot,
            binding: original.binding,
          });
        }),
      ).toBe("recorded");
      const expectNoCurrentFinding = () => {
        const status = fixture.cli(["status", "task"]);
        expect(status.code, status.stderr).toBe(0);
        expect(status.data).toMatchObject({
          phase: "paused",
          readyReceipt: null,
          findings: [],
        });
      };
      expectNoCurrentFinding();

      // Moving authentic evidence to the old merge's key cannot restore it to the walkthrough.
      expect(
        db.write((tx) => {
          tx.delete("sync-review-slot", currentKey);
          tx.put("sync-review-slot", priorKey, slot);
        }),
      ).toBe("recorded");
      expectNoCurrentFinding();
      expect(fixture.cli(["evidence", "task", receiptId]).code).toBe(0);
      expect(evidence(previous.verification.id)).toEqual(previous);
      return;
    }

    // then: a fresh check and independent reviewer approve the new pin while the original merge and receipts remain intact
    expect(refreshed.code, refreshed.stderr).toBe(0);
    expect(
      refreshed.data,
      JSON.stringify(refreshed.data?.delivery),
    ).toMatchObject({
      phase: "ready",
      head,
      readyReceipt: expect.any(String),
      sessionsStarted: 6,
    });
    const current = refreshed.data.readyReceipt;
    expect(current).not.toBe(previous.verification.id);
    const next = evidence(current);
    expect(next.verification.candidate).toBe(previous.verification.candidate);
    expect(next.evidence.syncHead).toEqual(previous.evidence.syncHead);
    expect(next.evidence.observed).toEqual(previous.evidence.observed);
    expect(next.evidence.targetPin).toMatchObject({
      taskHead: head,
      mainTip: head,
      previousMainTip: oldMain,
      id: next.evidence.stageCheckGate.subject.binding.targetPinId,
    });
    expect(next.evidence.stageCheckGate.subject.binding).toMatchObject({
      taskHead: head,
      mainTip: head,
      targetPinId: expect.any(String),
    });
    expect(next.evidence.stageCheckGate.subject.binding.targetPinId).not.toBe(
      previous.evidence.stageCheckGate.subject.binding.targetPinId,
    );
    expect(next.evidence.review?.approval.assignment.actor).not.toBe(
      previous.evidence.review?.approval.assignment.actor,
    );
    expect(next.evidence.stageCheckGate.current[0]?.receiptId).not.toBe(
      previous.evidence.stageCheckGate.current[0]?.receiptId,
    );
    expect(evidence(previous.verification.id)).toEqual(previous);
    {
      using db = openStorage(fixture.store, "read-only");
      expect(db.read((tx) => tx.all("sync-head"))).toEqual([
        previous.evidence.syncHead?.receipt,
      ]);
    }

    // and: replay preserves the fresh handoff and only its receipt can be accepted
    const replay = fixture.invoke(resume);
    expect(replay.code, replay.stderr).toBe(0);
    expect(replay.data).toMatchObject({
      phase: "ready",
      readyReceipt: current,
      sessionsStarted: 6,
    });
    expect(accepts(previous.verification.id).code).toBe(1);
    if (followup === "matching replay") {
      const accepted = accepts(current);
      expect(accepted.code, accepted.stderr).toBe(0);
      expect(accepted.data).toMatchObject({
        kind: "accepted",
        verification: { id: current, head },
      });
    }
    expect(fixture.turns().slice(turns.length)).toMatchObject([
      {
        role: "reviewer",
        card: null,
        task: {
          purpose: "post-sync",
          parents: [first.data.head, oldMain],
          currentTarget: { taskHead: head, mainTip: head },
        },
      },
    ]);
    expect(containers()).toBe(started + 2);
    expect(fixture.git("show-ref")).toBe(refs);
    expect(fixture.git("reflog", "show", branch)).toBe(taskLog);
    expect(fixture.git("show", "-s", "--format=%P", branch)).toBe(parents);

    if (followup === "subsequent main advance") {
      // when: main moves beyond the refreshed sync head and another pin update is interrupted
      fixture.git(
        "commit",
        "--allow-empty",
        "-m",
        "Advance beyond the renewed pin",
      );
      const finalMain = fixture.git("rev-parse", "main");
      expect(accepts(current).code).toBe(1);
      const repinned = fixture.invoke(resume, "target-pin");
      expect(repinned.signal, repinned.stderr).toBe("SIGKILL");
      expectRetirement(next);
      expect(accepts(current).code).toBe(1);

      // then: recovery verifies the new pair and preserves both earlier receipts
      const continued = fixture.invoke(resume);
      expect(continued.code, continued.stderr).toBe(0);
      expect(continued.data).toMatchObject({
        phase: "ready",
        sessionsStarted: 8,
      });
      expect(fixture.git("show", "-s", "--format=%P", branch)).toBe(
        `${head} ${finalMain}`,
      );
      expect(fixture.git("rev-parse", "main")).toBe(finalMain);
      expect(continued.data.readyReceipt).not.toBe(current);
      const final = evidence(continued.data.readyReceipt);
      expect(final.evidence.priorSyncs).toEqual([
        previous.evidence.syncHead?.receipt,
      ]);
      expect(final.evidence.stageCheckGate.subject.binding).toMatchObject({
        taskHead: continued.data.head,
        mainTip: finalMain,
      });
      expect(accepts(current).code).toBe(1);
      expect(evidence(previous.verification.id)).toEqual(previous);
      expect(evidence(current)).toEqual(next);
    }
  } finally {
    fixture.dispose();
  }
}

it.each([
  "matching replay",
  "subsequent main advance",
  "blocking review",
] as const)(
  "rechecks an existing two-parent task sync when main fast-forwards to it and $0",
  recheckSyncedHandoff,
  120_000,
);
