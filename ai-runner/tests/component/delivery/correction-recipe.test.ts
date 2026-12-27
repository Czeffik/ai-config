import { beforeAll, expect, it } from "vitest";
import type { CorrectionReservation } from "../../../src/domain/delivery/correction-binding.js";
import {
  validateDeliveryChain,
  type CommitProof,
} from "../../../src/domain/delivery/links.js";
import type { OrdinaryCheckRecord } from "../../../src/domain/coordination/ordinary-checks.js";
import { currentRun } from "../../../src/infrastructure/sqlite/ledger.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { buildCli, cliWorkspace } from "../../fixtures/cli/workspace.js";
import { approve } from "../../fixtures/delivery/approved.js";
import { refundWorkspace } from "../../fixtures/delivery/refund.js";

const image = process.env.AI_RUNNER_CHECKS_IMAGE;
const checker = () => ({
  image: image!,
  docker:
    process.env.AI_RUNNER_CHECKS_DOCKER_EXECUTABLE ?? "/usr/local/bin/docker",
  socket: process.env.AI_RUNNER_CHECKS_DOCKER_SOCKET ?? "/var/run/docker.sock",
});
beforeAll(buildCli, 25_000);

function assignmentActivity(fixture: ReturnType<typeof refundWorkspace>) {
  using db = openStorage(fixture.store, "read-only");
  return {
    ...db.read((tx) => ({
      attempts: tx.all("attempt").length,
      sessions: currentRun(tx, "task")!.sessionsStarted,
    })),
    turns: fixture.turns().length,
  };
}

function expectAssignmentConflict(
  fixture: ReturnType<typeof refundWorkspace>,
  ref: string,
  card: string,
) {
  const args = ["assign", "task", card, "--ref", ref];
  const before = assignmentActivity(fixture);
  const preview = fixture.invoke([...args, "--preview"]);
  const live = fixture.invoke([...args, "--authorize", "--live"]);
  expect(live.stderr).toContain("[conflict]");
  expect(live.code).toBe(1);
  expect(preview.stderr, JSON.stringify(preview.data)).toContain("[conflict]");
  expect(preview.code).toBe(live.code);
  expect(assignmentActivity(fixture)).toEqual(before);
}

it.skipIf(!image)(
  "previews ordinary and independent assignments and denies assignment during a pending check",
  () => {
    // given: A precedes B and C is independent
    const fixture = refundWorkspace(checker());
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const claim = (card: string) => {
        const args = ["assign", "task", card, "--ref", ref];
        const before = assignmentActivity(fixture);
        const preview = fixture.invoke([...args, "--preview"]);
        expect(preview.code, preview.stderr).toBe(0);
        expect(preview.data.selection).toEqual({ kind: "claim", cardId: card });
        expect(assignmentActivity(fixture)).toEqual(before);
        const live = fixture.invoke([...args, "--authorize", "--live"]);
        expect(live.code, live.stderr).toBe(0);
        expect(assignmentActivity(fixture)).toEqual({
          attempts: before.attempts + 1,
          sessions: before.sessions + 1,
          turns: before.turns + 1,
        });
      };

      // when: A starts and asks a question
      claim("A");
      expect(fixture.cli(["status", "task"]).data.questions).toMatchObject([
        { id: "deduction", generation: 1 },
      ]);

      // then: B stays blocked and C can be assigned while A waits
      expectAssignmentConflict(fixture, ref, "B");
      claim("C");
      expect(fixture.turns().map(({ card }) => card)).toEqual(["A", "C"]);

      // and: C's pending check prevents assigning it again
      expectAssignmentConflict(fixture, ref, "C");
    } finally {
      fixture.dispose();
    }
  },
  45_000,
);

it.skipIf(!image).each([
  { scenario: "mixed-correction", corrections: 2, ready: true },
  { scenario: "mixed-missing-recheck", corrections: 2, ready: false },
  { scenario: "mixed-correction", corrections: 1, ready: false },
])(
  "resumes a failed correction with $scenario and allowance $corrections",
  ({ scenario, corrections, ready }) => {
    // given: a first correction for a Should fix finding fails the approved check
    const fixture = refundWorkspace({
      ...checker(),
      scenario,
      limits: { corrections },
    });
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const step = (action: string, ...flags: string[]) =>
        fixture.invoke([
          action,
          "task",
          "--ref",
          ref,
          "--authorize",
          "--live",
          ...flags,
        ]);
      for (const action of ["assign", "check", "review", "fix", "check"]) {
        const result = step(action);
        expect(result.code, result.stderr).toBe(0);
        // A pending correction and its pending check both take priority over assignment.
        if (action === "review" || action === "fix")
          expectAssignmentConflict(fixture, ref, "C");
      }
      expect(fixture.turns().map(({ role }) => role)).toEqual([
        "implementer",
        "reviewer",
        "correction",
      ]);
      expect(fixture.cli(["status", "task"]).data.phase).toBe("fixing");
      expect(fixture.git("rev-parse", "codex/cli-fixture")).toBe(
        fixture.mainTip,
      );

      // when: the owner tries to assign C while the failed check requires correction
      expectAssignmentConflict(fixture, ref, "C");

      // when: a new process resumes the approved run from the failed check
      const resumed = step("execute", "--resume");
      expect(resumed.code, resumed.stderr).toBe(0);
      const status = fixture.cli(["status", "task"]).data;
      const turns = fixture.turns();
      using db = openStorage(fixture.store, "read-only");
      const evidence = db.read((tx) => ({
        reservations: tx
          .get<readonly string[]>("correction-start", ["task", ref, "C"])!
          .map((id) =>
            tx.get<CorrectionReservation>("correction-reservation", [id])!,
          ),
        receipts: tx
          .all<OrdinaryCheckRecord>("ordinary-check")
          .map(({ execution }) => execution.receipt),
        rechecks: tx.all("correction-recheck"),
        integrations: tx.all<CommitProof>("integration"),
      }));
      expect(evidence.reservations, JSON.stringify(resumed.data)).toHaveLength(
        corrections,
      );
      expect(evidence.reservations[0]).toMatchObject({
        sourceFindingIds: ["refund-coverage"],
        requiredFindingIds: ["refund-coverage"],
      });
      if (corrections === 1) expect(turns).toHaveLength(3);
      if (corrections === 2) {
        const [original, latest] = evidence.reservations;
        const failure = evidence.receipts.find(({ passed }) => !passed);
        expect(failure).toBeDefined();
        expect(latest).toMatchObject({
          originalTree: failure?.candidate,
          sourceReceiptId: failure?.id,
          sourceFindingIds: [],
          requiredFindingIds: ["refund-coverage"],
          recheckId: expect.any(String),
        });
        expect(latest?.recheckId).not.toBe(original?.recheckId);
        expect(turns[3]).toMatchObject({
          role: "correction",
          task: {
            correction: {
              sourceReceiptId: failure?.id,
              checks: [failure],
              requiredIds: ["refund-coverage"],
              findings: [
                expect.objectContaining({
                  id: "refund-coverage",
                  reviewId: original?.sourceReceiptId,
                }),
              ],
            },
          },
        });
        expect(turns[4]).toMatchObject({
          role: "reviewer",
          task: {
            review: {
              correction: {
                sourceReceiptId: failure?.id,
                checks: [failure],
                requiredIds: ["refund-coverage"],
                responses: [
                  expect.objectContaining({
                    id: "refund-coverage",
                    decision: "fixed",
                  }),
                ],
              },
            },
          },
        });
        expect(turns[4].task.assignment.sessionId).not.toBe(
          turns[3].task.assignment.sessionId,
        );
      }

      // then: only verified inherited dispositions and fresh checks allow one commit
      if (!ready) {
        expect(status.phase).not.toBe("ready");
        expect(evidence.rechecks).toEqual([]);
        expect(evidence.integrations).toEqual([]);
        expect(fixture.git("rev-parse", "codex/cli-fixture")).toBe(
          fixture.mainTip,
        );
        return;
      }
      expect(status.phase, JSON.stringify(resumed.data)).toBe("ready");
      const latest = evidence.reservations[1]!;
      const integration = evidence.integrations[0]!;
      expect(evidence.integrations).toHaveLength(1);
      expect(integration.correction).toEqual({
        kind: "check",
        correctionAttemptId: latest.attemptId,
        originalTree: latest.originalTree,
        previousCheckIds: [latest.sourceReceiptId],
        recheckReceiptId: latest.recheckId,
      });
      expect(evidence.rechecks).toMatchObject([
        {
          id: latest.recheckId,
          candidate: integration.link.candidate,
          attemptId: latest.attemptId,
          requiredFindingIds: ["refund-coverage"],
        },
      ]);
      expect(integration.link.checkReceipts).toMatchObject([
        { candidate: integration.link.candidate, passed: true },
      ]);
      expect(integration.link.checkReceipts[0]?.id).not.toBe(
        latest.sourceReceiptId,
      );
      expect(
        fixture.git(
          "rev-list",
          "--count",
          `${fixture.mainTip}..codex/cli-fixture`,
        ),
      ).toBe("1");
      expect(fixture.git("rev-parse", "main")).toBe(fixture.mainTip);
    } finally {
      fixture.dispose();
    }
  },
  120_000,
);

it("rejects a whitespace-only recipe ID before plan review or approval", () => {
  const fixture = cliWorkspace();
  try {
    expect(
      fixture.cli([
        "start",
        "task",
        "--repo",
        fixture.repository,
        "--authorize",
      ]).code,
    ).toBe(0);
    const draft = JSON.parse(fixture.draft());
    draft.profile.checks[0].recipeId = " \t ";
    expect(
      fixture.cli(["save-plan", "task", "--authorize"], JSON.stringify(draft))
        .code,
    ).toBe(2);
  } finally {
    fixture.dispose();
  }
});

it.skipIf(!image)(
  "preserves recipe labels across card evidence, restart and stage proof",
  () => {
    const checks = [
      { recipeId: " check stage ", scope: "stage" },
      { recipeId: "constructor", scope: "card", cardId: "C" },
      { recipeId: "__proto__", scope: "card", cardId: "C" },
      { recipeId: "toString", scope: "stage" },
    ] as const;
    const fixture = refundWorkspace({
      ...checker(),
      scenario: "manual",
      checks,
    });
    try {
      const ref = approve(fixture, "task", fixture.draft);
      const step = (action: string, ...flags: string[]) =>
        fixture.invoke([action, "task", "--ref", ref, "--authorize", ...flags]);
      for (const action of ["assign", "check", "check", "review", "record"]) {
        const result = step(action, ...(action === "record" ? [] : ["--live"]));
        expect(result.code, `${action}: ${result.stderr}`).toBe(0);
        if (action === "review")
          expect(
            fixture.cli(["status", "task"]).data.phase,
            JSON.stringify(result.data),
          ).toBe("reviewed");
      }
      const result = step("execute", "--resume", "--live");
      expect(result.code, result.stderr).toBe(0);
      expect(result.data).toMatchObject({ phase: "ready", sessionsStarted: 3 });
      using db = openStorage(fixture.store, "read-only");
      const { active, card, receipts } = db.read((tx) => ({
        active: currentRun(tx, "task")!.state.history.at(-1)!,
        card: tx.all<CommitProof>("integration")[0]!,
        receipts: tx
          .all<OrdinaryCheckRecord>("ordinary-check")
          .map(({ execution }) => execution.receipt),
      }));
      expect(Object.keys(card.link.attempts).sort()).toEqual([
        "__proto__",
        "constructor",
      ]);
      expect(receipts.map(({ recipeId }) => recipeId).sort()).toEqual(
        checks.map(({ recipeId }) => recipeId).sort(),
      );
      expect(
        card.link.checkBindings.map(({ recipeId }) => recipeId).sort(),
      ).toEqual(["__proto__", "constructor"]);
      const reordered = Object.fromEntries(
        Object.entries(card.link.attempts).reverse(),
      );
      const link = { ...card.link, attempts: reordered };
      expect(
        validateDeliveryChain(active, "task", ref, [link], {
          integration: (id) => (id === card.link.id ? card : null),
        }),
      ).toMatchObject({ head: card.link.commit });
      expect(
        fixture.git(
          "rev-list",
          "--count",
          `${fixture.mainTip}..codex/cli-fixture`,
        ),
      ).toBe("1");
    } finally {
      fixture.dispose();
    }
  },
  120_000,
);
