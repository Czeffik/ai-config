import { expect, it } from "vitest";
import {
  decideSyncCheck,
  decideSyncPreview,
  decideTargetPin,
} from "../../../src/domain/conflicts/sync.js";
import {
  ordinaryCheckProof,
  recordOrdinaryCheck,
  reserveOrdinaryCheck,
} from "../../../src/domain/coordination/ordinary-checks.js";
import { recoverInterruptedCommit } from "../../../src/domain/delivery/recovery.js";
import { same } from "../../../src/domain/coordination/identity.js";
import { fixture } from "./ordinary-check-fixtures.js";

it.each(["included", "distinct"] as const)(
  "retains an authorized main pin across a trusted card receipt and uses fresh %s target evidence",
  async (ancestry) => {
    // given: an owner pins a forward main tip while the last card is still pending
    const f = fixture("stage", false, true);
    const complete = f.run();
    f.updateRun({
      links: complete.links.slice(0, -1),
      subject: { ...complete.subject, head: f.a.commit, tree: f.a.candidate },
    });
    let recorded = false;
    const port = {
      ...f.port,
      integration: (id: string) =>
        id !== f.b.id || recorded ? f.port.integration(id) : null,
    };
    const plan = {
      state: f.run().state,
      digest: f.digest,
      planRef: f.owner.planRef,
      operator: f.operator,
    };
    const planTaskIntent = plan.state.history[0]!.plan.goal;
    const baseline = f.targetObservation().branches;
    const original = { ...baseline, mainTip: "f".repeat(40) };
    const pinId = "advanced-main-during-work";
    const authority = {
      owner: f.owner,
      operator: f.operator,
      leaseId: "run-lease",
      leaseUntil: 30,
      status: "active" as const,
    };
    const advancement = {
      from: baseline.mainTip,
      to: original.mainTip,
      ancestry: "forward" as const,
    };
    const previous = {
      ...original,
      preview: null,
      ancestors: null,
      stateVersion: f.run().version,
      targetPin: null,
      conflictsStarted: 0,
      sessionsStarted: 1,
      spentUsd: "0",
      uncertain: false,
    };
    const pending = {
      plan,
      branch: original,
      links: f.run().links,
      planTaskIntent,
    };
    const authorized = decideTargetPin(
      {
        request: { ...pending, targetPinId: pinId },
        id: pinId,
        expectedVersion: f.run().version,
        authority,
        advancement,
      },
      { ...previous, authority, observedAdvancement: advancement, now: 1 },
      port,
    );
    if (authorized.kind !== "eligible")
      throw Error("expected valid partial-chain pin");
    const pin = authorized.pin;
    f.updateRun({
      version: f.run().version + 1,
      target: f.targetObservation(pin, baseline.mainTip),
    });
    const oldPreview = {
      ...original,
      kind: "clean" as const,
      previewId: "old-preview",
      tree: "8".repeat(40),
      base: baseline.mainTip,
      observedVersion: f.run().version,
    };
    const oldFacts = {
      ...previous,
      stateVersion: f.run().version,
      preview: oldPreview,
      targetPin: pin,
      ancestors: f.run().target!.ancestors,
    };
    const old = decideSyncPreview(
      { ...pending, targetPinId: pin.id },
      oldFacts,
      port,
    );
    if (old.kind !== "prepare-checks") throw Error("expected earlier preview");
    expect(old.intake).toBe("waiting-for-cards");

    // when: the exact durable card proof reconciles one later direct child
    const trusted = f.port.integration(f.b.id)!;
    const { observed, ...proof } = trusted;
    expect(
      await recoverInterruptedCommit(
        {
          ...plan,
          authority: f.authority,
          expectedVersion: f.run().version,
          links: f.run().links,
          intent: proof.intent,
          observed,
          eventId: "record-last-card",
        },
        {
          ...port,
          pendingCommit: () => proof,
          async apply(intent) {
            if (
              intent.expectedVersion !== f.run().version ||
              !same(intent.links, f.run().links) ||
              recorded
            )
              return { kind: "conflict" as const };
            recorded = true;
            f.updateRun({
              links: complete.links,
              version: f.run().version + 1,
              subject: { ...complete.subject, generation: f.run().version + 1 },
            });
            return { kind: "recorded" as const };
          },
        },
      ),
    ).toMatchObject({ kind: "recorded", commit: f.b.commit });
    expect(f.run().subject.head).not.toBe(pin.taskHead);
    expect(
      (await reserveOrdinaryCheck(f.request("stale-ancestry"), f.digest, port))
        .kind,
    ).toBe("rejected");

    // then: fresh observations use the same immutable main pin at the new task head
    const base = ancestry === "included" ? pin.mainTip : baseline.mainTip;
    f.updateRun({ target: f.targetObservation(pin, base) });
    const target = f.run().target!;
    const current = {
      ...pending,
      branch: target.branches,
      links: f.run().links,
    };
    const preview = {
      ...target.branches,
      kind: "clean" as const,
      previewId: "current-preview",
      tree: "9".repeat(40),
      base,
      observedVersion: f.run().version,
    };
    const facts = {
      ...oldFacts,
      ...target.branches,
      stateVersion: f.run().version,
      preview,
      ancestors: target.ancestors,
    };
    const missingReceipt = {
      ...port,
      integration: (id: string) =>
        id === f.b.id ? null : port.integration(id),
    };
    expect(decideSyncPreview(current, facts, missingReceipt)).toMatchObject({
      reason: "delivery-chain-unverified",
    });
    expect(
      (
        await reserveOrdinaryCheck(
          f.request("untrusted-chain"),
          f.digest,
          missingReceipt,
        )
      ).kind,
    ).toBe("rejected");
    expect(
      decideSyncPreview(
        current,
        { ...facts, preview: oldPreview, ancestors: oldFacts.ancestors },
        port,
      ),
    ).toMatchObject({ reason: "preview-unverified" });
    expect(
      decideSyncPreview(
        current,
        {
          ...facts,
          targetPin: { ...pin, taskHead: "7".repeat(40) },
        },
        port,
      ),
    ).toMatchObject({ reason: "target-pin-unverified" });

    f.updateRun({
      target: { ...target, pin: { ...pin, taskHead: "7".repeat(40) } },
    });
    expect(
      (
        await reserveOrdinaryCheck(
          f.request("foreign-pin-head"),
          f.digest,
          port,
        )
      ).kind,
    ).toBe("rejected");
    f.updateRun({ target });

    const next = decideSyncPreview(current, facts, port);
    expect(
      decideSyncPreview({ ...current, targetPinId: pin.id }, facts, port),
    ).toEqual(next);
    expect(
      decideSyncPreview(
        { ...current, targetPinId: "different-pin" },
        facts,
        port,
      ),
    ).toMatchObject({ reason: "target-pin-unverified" });
    if (ancestry === "included") {
      expect(next.kind).toBe("up-to-date");
      expect(
        (
          await reserveOrdinaryCheck(
            f.request("fresh-stage-check"),
            f.digest,
            port,
          )
        ).kind,
      ).toBe("reserved");
      expect(
        await recordOrdinaryCheck(
          await f.observe("fresh-stage-check", true),
          port,
        ),
      ).toMatchObject({ disposition: "passed" });
      expect(
        ordinaryCheckProof(f.owner, f.run().version, f.digest, port)?.proof
          .records,
      ).toHaveLength(1);
    } else {
      expect(next).toMatchObject({
        kind: "prepare-checks",
        intake: "ready",
        invalidate: ["checks", "review", "verification"],
        candidate: {
          taskHead: f.b.commit,
          mainTip: pin.mainTip,
          targetPinId: pin.id,
          previewId: preview.previewId,
        },
      });
      expect(
        (await reserveOrdinaryCheck(f.request("must-sync"), f.digest, port))
          .kind,
      ).toBe("rejected");
      if (next.kind !== "prepare-checks")
        throw Error("expected fresh sync candidate");
      const check = {
        request: current,
        purpose: "pre-sync" as const,
        expectedVersion: f.run().version,
        recipeId: plan.state.history[0]!.profile.checks.find(
          (entry) => entry.scope === "stage",
        )!.recipeId,
        attemptId: "current-sync-check",
      };
      const checkFacts = {
        ...facts,
        checks: null,
        workerEffects: [],
        checkSlot: null,
        reviewSlot: null,
      };
      expect(
        decideSyncCheck(
          check,
          { ...checkFacts, candidate: old.candidate },
          port,
        ),
      ).toMatchObject({ reason: "sync-candidate-unverified" });
      expect(
        decideSyncCheck(
          check,
          {
            ...checkFacts,
            candidate: next.candidate,
          },
          { ...port, stageCheckGate: () => null },
        ),
      ).toMatchObject({
        kind: "eligible",
        attempt: {
          subject: {
            binding: {
              taskHead: f.b.commit,
              targetPinId: pin.id,
              previewId: preview.previewId,
            },
          },
        },
      });
    }
  },
);
