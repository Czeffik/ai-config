import type {
  HistoryEvent,
  HistoryRole,
} from "../../../src/domain/review/history/checkpoints.js";
import {
  prepareReview,
  recordReview,
  type CheckEvidence,
  type ReviewObservation,
  type ReviewRound,
} from "../../../src/domain/review/history/rounds.js";
import type { AuthorObservation } from "../../../src/domain/review/history/observations.js";
import {
  createSnapshot,
  type Snapshot,
  type SnapshotInput,
} from "../../../src/domain/review/history/snapshots.js";
import { sha256 } from "../../../src/infrastructure/review-history/diff.js";
import { createReviewHistory } from "../../../src/infrastructure/review-history/store.js";
import { historyFixture, runId, snapshotInput, utc } from "./workspace.js";

type FixtureEvent = {
  [Kind in HistoryEvent["kind"]]: Omit<
    Extract<HistoryEvent, { kind: Kind }>,
    "key" | "utc"
  >;
}[HistoryEvent["kind"]];

export function observedSnapshot(input: SnapshotInput) {
  const result = createSnapshot(input, sha256);
  if (result.kind !== "snapshot") throw Error(result.reason);
  return result.snapshot;
}

export function timelineFixture(
  fixture: Pick<ReturnType<typeof historyFixture>, "workspace" | "report">,
) {
  const observed = fixture.workspace.historyObservation();
  if (observed.kind !== "observed") throw Error(observed.reason);
  const identity = { runId, pin: observed.pin };
  const opened = createReviewHistory(fixture.report, identity);
  if (opened.kind !== "created") throw Error(opened.reason);
  const { store, initial } = opened;
  let cursor = initial;
  let key = 0;
  const record = (input: FixtureEvent, snapshot?: Snapshot) => {
    const event = { ...input, key: `event-${++key}`, utc };
    const result = store.append(cursor, event, snapshot);
    if (result.kind === "saved") cursor = result.checkpoint.cursor;
    return result;
  };
  function save(input: FixtureEvent, snapshot?: Snapshot) {
    const result = record(input, snapshot);
    if (result.kind !== "saved")
      throw Error(
        result.kind === "refused" ? result.reason : "Duplicate fixture record",
      );
    return result.checkpoint;
  }
  function attempt<const R extends HistoryRole>(
    phase: HistoryEvent["phase"],
    round: number,
    ref: string,
    id: string,
    role: R,
  ) {
    const requested = { model: "fixture-model", effort: "high" };
    save({
      phase,
      round,
      kind: "attempt-started",
      attemptId: id,
      candidateRef: ref,
      taskId: "fixture-task",
      role,
      requested,
    });
    save({
      phase,
      round,
      kind: "attempt-completed",
      attemptId: id,
      status: "completed",
      observed: null,
      usageKnown: null,
    });
    return {
      id,
      role,
      requested,
      observed: null,
      usageKnown: null,
      status: "completed",
      utc,
    };
  }
  function draft(candidate: Snapshot, round: number) {
    save(
      {
        phase: candidate.scope.artifact,
        round,
        kind: "snapshot",
        candidateRef: candidate.ref,
      },
      candidate,
    );
  }
  function reviewRound(
    input: Readonly<{
      candidate: Snapshot;
      round: number;
      earlier: readonly ReviewRound[];
      findings: ReviewObservation["findings"];
      rechecks?: ReviewObservation["rechecks"];
      check: CheckEvidence | null;
      author?: AuthorObservation;
      reviewAttempt?: ReviewObservation["attempt"];
    }>,
  ) {
    const {
      candidate,
      round,
      earlier,
      check,
      author,
      findings,
      rechecks = [],
    } = input;
    const phase = candidate.scope.artifact;
    const role = phase === "plan" ? "planReviewer" : "codeReviewer";
    const files = Object.fromEntries(
      candidate.files.map(({ path, content }) => [path, content]),
    );
    if (candidate.plan !== null)
      files["plan.json"] = JSON.stringify(candidate.plan, null, 2);
    const prepared = prepareReview(
      {
        scope: candidate.scope,
        rounds: earlier,
        candidate: {
          scope: candidate.scope,
          ref: candidate.ref,
          parentRef: candidate.parentRef,
          files,
          delta: [],
          check,
        },
        author,
      },
      sha256,
    );
    if (prepared.kind !== "prepared") throw Error(prepared.reason);
    const reviewer =
      input.reviewAttempt ??
      attempt(phase, round, candidate.ref, `${phase}-reviewer-${round}`, role);
    const normalized = recordReview(prepared, {
      candidateRef: candidate.ref,
      attempt: reviewer,
      findings,
      rechecks,
    });
    if (normalized.kind !== "recorded") throw Error(normalized.reason);
    return normalized.round;
  }
  function reviewed(input: Parameters<typeof reviewRound>[0]) {
    const review = reviewRound(input);
    save({
      phase: review.phase,
      round: review.round,
      kind: "review-recorded",
      review,
    });
    return review;
  }
  return {
    identity,
    store,
    record,
    save,
    attempt,
    draft,
    reviewed,
    reviewRound,
    read: () => store.read(cursor),
    base: snapshotInput(observed.pin, observed.files),
  };
}

export function seedReviewedPlan(timeline: ReturnType<typeof timelineFixture>) {
  const original = observedSnapshot(timeline.base);
  timeline.draft(original, 0);
  const plan = observedSnapshot({
    ...timeline.base,
    baselineRef: original.ref,
    plan: { goal: "Return the agreed count" },
  });
  timeline.draft(plan, 1);
  timeline.reviewed({
    candidate: plan,
    round: 1,
    earlier: [],
    check: null,
    findings: [],
  });
  return plan;
}

export function codeBaselineInput(
  timeline: ReturnType<typeof timelineFixture>,
  plan: Snapshot,
): SnapshotInput {
  return {
    ...timeline.base,
    scope: {
      ...timeline.base.scope,
      artifact: "code",
      milestone: "aggregate:counter",
    },
    approvedPlanRef: plan.ref,
  };
}
