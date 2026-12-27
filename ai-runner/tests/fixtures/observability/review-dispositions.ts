import type { ModelAssignment } from "../../../src/domain/coordination/identity.js";
import type { RoleCompletionIntent } from "../../../src/domain/coordination/roles.js";
import type { CorrectionReservation } from "../../../src/domain/delivery/correction-binding.js";
import type { Identity } from "../../../src/domain/usage/accounting.js";
import { reportAttemptEvidence } from "../../../src/infrastructure/config/composition-report-attempts.js";
import {
  openStorage,
  type Transaction,
} from "../../../src/infrastructure/sqlite/storage.js";
import type { StoredCorrectionOutcome } from "../../../src/infrastructure/sqlite/correction-outcome.js";
import type { ReportSnapshot } from "../../../src/interfaces/reports/private-report.js";

export const owner = {
  runId: "private-run",
  planRef: "private-plan",
  repository: "/disposable",
};
const cardId = "private-card";
type Review = Extract<
  RoleCompletionIntent["evidence"]["review"],
  { findings: unknown }
>;
type Finding = Review["findings"][number]["reports"][number];

export function group(
  ids: readonly string[],
  priority: Finding["priority"] = "must-fix",
): Review["findings"][number] {
  const duplicateKey = `issue-${ids[0]}`;
  return {
    duplicateKey,
    priority,
    reports: ids.map((id) => ({
      id,
      duplicateKey,
      origin: "independent inspection",
      scope: "card",
      location: "src/change.ts:1",
      priority,
      severity: priority === "nice-to-have" ? "minor" : "major",
      rule: "contract",
      trigger: "fixture trigger",
      impact: "fixture impact",
      evidence: "fixture evidence",
      reproduction: "fixture reproduction",
      resolution: "fixture resolution",
    })),
  };
}

function ledger(tx: Transaction) {
  // The scenario adds only the stopped lifecycle and receipt rows consumed by reporting.
  const roster: { assignment: ModelAssignment; identity: Identity }[] = [];
  const starts: string[] = [];
  function attempt(
    attemptId: string,
    role: "reviewer" | "correction",
    input: string,
    result: unknown,
    review: Review | null,
    worker?: ModelAssignment,
  ) {
    const assignment: ModelAssignment = {
      ...owner,
      id: `assignment-${attemptId}`,
      attemptId,
      role,
      scope: { kind: "card", cardId },
      generation: roster.length + 1,
      sessionId: `session-${attemptId}`,
      actor: `actor-${attemptId}`,
      profileId: "private-profile",
      input,
      files: [],
      toolPolicy: "restricted-v1",
      reviewId: review && `receipt-${attemptId}`,
      requested: {
        provider: "fixture",
        client: "fixture",
        model: "fixture",
        effort: "high",
      },
      worktree: {
        ...owner,
        id: `view-${attemptId}`,
        claimId: `claim-${attemptId}`,
        generation: 1,
        attemptId,
        path: `/disposable/${attemptId}`,
        ref: `refs/heads/${attemptId}`,
        head: "f".repeat(40),
        access: role === "reviewer" ? "read" : "write",
      },
      ...(worker && {
        reviewSubject: {
          worker: worker.actor,
          ref: worker.worktree.ref,
          claimId: worker.worktree.claimId,
          generation: worker.generation,
          workerAttemptId: worker.attemptId,
          head: worker.worktree.head,
        },
      }),
    };
    const identity: Identity = {
      runId: owner.runId,
      approvedRef: owner.planRef,
      scope: "card",
      scopeId: cardId,
      role,
      assignmentId: assignment.id,
      attemptId,
      segmentId: `segment-${attemptId}`,
    };
    const observation = {
      assignment,
      reservationId: `launch-${attemptId}`,
      observationId: `observation-${attemptId}`,
      exit: "stopped",
      result,
    };
    tx.insert("role-result", [owner.runId, attemptId], {
      expected: { reservation: { expectedVersion: roster.length } },
      evidence: { observation, review },
      transition: { result: "completed" },
    });
    roster.push({ identity, assignment });
    return assignment;
  }

  return {
    review(
      id: string,
      input: string,
      findings: Review["findings"],
      worker?: ModelAssignment,
    ) {
      const kind = findings.some(({ priority }) => priority !== "nice-to-have")
        ? "blocked"
        : "passed";
      const assignment = attempt(
        id,
        "reviewer",
        input,
        { kind: "review" },
        { version: 1, kind, findings },
        worker,
      );
      if (kind === "blocked") {
        tx.insert("blocking-review", [assignment.reviewId!], {
          evidence: {
            version: 1,
            id: assignment.reviewId,
            planRef: owner.planRef,
            attemptId: id,
            candidate: input,
            scope: "card",
            reviewedRef: worker?.worktree.ref ?? "refs/heads/initial",
            worker: worker?.actor ?? "initial-implementer",
            reviewer: assignment.actor,
            findings: findings.flatMap(({ reports }) =>
              reports.map(
                ({ priority, severity, evidence, resolution, ...f }) => ({
                  id: f.id,
                  severity: priority,
                  priority: severity,
                  rule: f.rule,
                  location: f.location,
                  trigger: f.trigger,
                  impact: f.impact,
                  evidence: [evidence],
                  reproduction: f.reproduction,
                  expectedResolution: resolution,
                }),
              ),
            ),
          },
        });
      }
      return assignment;
    },
    correct(
      slot: Pick<
        CorrectionReservation,
        | "attemptId"
        | "originalTree"
        | "sourceReceiptId"
        | "sourceFindingIds"
        | "requiredFindingIds"
        | "recheckId"
      >,
      tree: string | null,
    ) {
      const worker = attempt(
        slot.attemptId,
        "correction",
        "f".repeat(40),
        tree ? { kind: "candidate", tree } : { kind: "failed" },
        null,
      );
      starts.push(slot.attemptId);
      tx.put("correction-start", [owner.runId, owner.planRef, cardId], starts);
      tx.insert("correction-reservation", [slot.attemptId], {
        kind: "correction-reservation",
        ...slot,
        runId: owner.runId,
        planRef: owner.planRef,
        cardId,
      } satisfies CorrectionReservation);
      return worker;
    },
    outcome(
      worker: ModelAssignment,
      reviewer: ModelAssignment | null,
      submission: StoredCorrectionOutcome["submission"],
      kind: "blocked" | "passed" | "paused",
    ) {
      function output(assignment: ModelAssignment, value: unknown) {
        const observationId = `observation-${assignment.attemptId}`;
        tx.insert("role-structured-output", [observationId], {
          assignmentId: assignment.id,
          reservationId: `launch-${assignment.attemptId}`,
          output: value,
        });
        return observationId;
      }
      const { correctionId, responses, recheck } = submission;
      const workerObservationId = output(worker, {
        kind: "correction",
        correctionId,
        worker: worker.actor,
        responses,
      });
      const reviewerObservationId =
        reviewer &&
        output(reviewer, { kind: "recheck", correctionId, ...recheck });
      tx.insert("correction-outcome", [correctionId], {
        owner,
        correctionAttemptId: worker.attemptId,
        workerObservationId,
        reviewerAttemptId: reviewer?.attemptId ?? null,
        reviewerObservationId,
        outcome: { version: 1, kind },
        submission,
      } satisfies StoredCorrectionOutcome);
    },
    read(): ReportSnapshot {
      const items = roster.map(({ assignment, identity }) => ({
        assignment,
        identity,
        completed: tx.get<RoleCompletionIntent>("role-result", [
          owner.runId,
          assignment.attemptId,
        ]),
        stop: null,
        singleSegment: true,
      }));
      const { attempts, reviews, records } = reportAttemptEvidence(
        tx,
        items,
        null,
      );
      return {
        attempts,
        reviews,
        records,
        expected: items.map(({ assignment, identity }) => ({
          identity,
          sessionId: assignment.sessionId,
        })),
        observations: [],
        historical: [],
      };
    },
  };
}

export function reportLedger<T>(
  home: string,
  scenario: (fixture: ReturnType<typeof ledger>) => T,
) {
  using store = openStorage(home);
  const snapshots: T[] = [];
  if (
    store.write((tx) => {
      snapshots.push(scenario(ledger(tx)));
    }) !== "recorded"
  )
    throw Error("No report fixture recorded");
  return snapshots[0]!;
}
