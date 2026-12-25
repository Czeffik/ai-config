import { expect, it } from "vitest";
import { reserveStart } from "../../../src/domain/delivery/reservation.js";
import { deliveryLink } from "../../../src/domain/delivery/links.js";
import { transitionPlan } from "../../../src/domain/plans/transition.js";
import { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import {
  integrationLookup,
  workflowFixture,
} from "../../unit/delivery/fixtures.js";
import { temporaryHome } from "./fixtures.js";

it.each(["dependent", "independent"])(
  "rejects a %s successor with overlap and admits the remaining-only revision",
  async (shape) => {
    // given: A and C were incorporated on a prior approved revision
    using temp = temporaryHome();
    using store = openSqliteRunner(temp.home);
    using seed = openStorage(temp.home);
    const f = workflowFixture();
    const { state } = f.approved;
    const active = state.history[0]!;
    const owner = {
      runId: state.runId,
      repository: state.repository,
      planRef: active.ref,
    };
    const links = [f.c, f.a].map((link) => deliveryLink.parse(link));
    const integration = integrationLookup(f.c, f.a);
    expect(
      seed.write((tx) => {
        tx.insert("run", [owner.runId], {
          state,
          version: 7,
          phase: "implementing",
          sessionsStarted: 6,
          spentUsd: "0",
        });
        tx.insert("links", [owner.runId, owner.planRef], links);
        for (const link of links)
          tx.insert("integration", [link.id], integration.integration(link.id));
        tx.insert("execution-head", [owner.runId, owner.planRef], f.ha);
      }),
    ).toBe("recorded");
    const fence = store.claimSupervisor(owner.runId, null)!;
    const s = store.run(fence);
    expect(s.recordAuthority(f.input.authority)).toBe("recorded");
    const run = () => store.readRun(owner.runId)!;
    const currentRef = () => run().state.history.at(-1)!.ref;
    async function approveRevision(ids: readonly string[], label: string) {
      const authority = f.input.authority;
      const at =
        label === "overlap" ? "2026-01-02T00:00:00Z" : "2026-01-03T00:00:00Z";
      const apply = (
        action: string,
        command: object,
        proof = authority,
        reviewReceiptId?: string,
      ) =>
        transitionPlan(
          {
            action,
            eventId: `${label}-${action}`,
            authority: proof,
            expectedStateVersion: run().version,
            command: {
              state: run().state,
              operator: f.input.operator,
              digest: f.input.digest,
              at,
              ...command,
            },
            ...(reviewReceiptId ? { reviewReceiptId } : {}),
          },
          s.transition,
        );
      expect(
        await apply("replan", {
          planRef: currentRef(),
          reason: "Update requirements",
        }),
      ).toMatchObject({ kind: "recorded" });
      const profile = {
        ...active.profile,
        cards: active.profile.cards.filter((card) => ids.includes(card.id)),
        checks: active.profile.checks.filter(
          (entry) => entry.scope === "stage" || ids.includes(entry.cardId),
        ),
      };
      const plan = {
        ...active.plan,
        cards: active.plan.cards
          .filter((card) => ids.includes(card.id))
          .map((card) => ({
            ...card,
            dependsOn:
              label === "overlap" && shape === "dependent" && card.id === "B"
                ? ["A"]
                : [],
          })),
      };
      expect(await apply("save", { plan, profile })).toMatchObject({
        kind: "recorded",
      });
      const planRef = currentRef();
      const receiptId = `${label}-plan-review`;
      expect(
        s.recordPlanReview({
          id: receiptId,
          runId: owner.runId,
          planRef,
          author: plan.author,
          reviewer: "reviewer",
          passed: true,
        }),
      ).toBe("recorded");
      expect(
        await apply(
          "review",
          {
            planRef,
            author: plan.author,
            reviewer: "reviewer",
            findings: [],
            reviewReceiptId: receiptId,
          },
          authority,
          receiptId,
        ),
      ).toMatchObject({ kind: "recorded" });
      const approval = {
        actor: state.owner,
        proofId: `${label}-plan-approval`,
      };
      expect(s.recordAuthority(approval)).toBe("recorded");
      expect(
        await apply(
          "approve",
          { planRef, approvalProofId: approval.proofId },
          approval,
        ),
      ).toMatchObject({ kind: "recorded" });
      return { ...owner, planRef };
    }
    function approvalInput(next: typeof owner, proofId: string) {
      return {
        owner: next,
        expectedVersion: run().version,
        authority: { actor: state.owner, proofId },
        approvalId: `baseline-${proofId}`,
        completedCards: ["C", "A"],
        prior: s.baselineFacts(next)!,
      };
    }
    // when: A is still in the successor plan even though the baseline marks it completed
    const overlapping = await approveRevision(["A", "B"], "overlap");
    const invalid = approvalInput(overlapping, "reject-overlap");
    expect(s.recordBaselineDecision(invalid)).toBe("conflict");
    expect(s.approveBaseline(invalid)).toBe("conflict");
    expect(
      seed.read((tx) => tx.get("baseline", [owner.runId, overlapping.planRef])),
    ).toBeNull();
    // then: a new approved plan lists remaining work and retains the original receipts only as history
    const remaining = await approveRevision(["B"], "remaining");
    const valid = approvalInput(remaining, "accept-remaining");
    expect(s.recordBaselineDecision(valid)).toBe("recorded");
    expect(s.approveBaseline(valid)).toBe("recorded");
    expect(
      await reserveStart(
        {
          ...f.input,
          state: run().state,
          planRef: remaining.planRef,
          expectedVersion: run().version,
          links: [],
          started: 6,
          baseline: {
            kind: "approved-baseline",
            approvalId: valid.approvalId,
            completedCards: valid.completedCards,
          },
        },
        s.reservations,
      ),
    ).toMatchObject({ kind: "reserved" });
    expect(run()).toMatchObject({ sessionsStarted: 7, spentUsd: "0" });
    expect(
      seed.read((tx) => tx.get("links", [owner.runId, owner.planRef])),
    ).toEqual(links);
    expect(
      seed.read((tx) => tx.get("links", [owner.runId, remaining.planRef])),
    ).toBeNull();
  },
);
