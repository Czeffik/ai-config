import { encode } from "../../domain/review/history/bounds.js";
import type {
  HistoryCheckpoint,
  HistoryCursor,
  HistoryEvent,
  HistoryIdentity,
  HistoryRecord,
} from "../../domain/review/history/checkpoints.js";
import {
  matchesRecordedSource,
  prepareReview,
  validateRecordedHistory,
  type ReviewObservation,
  type ReviewRound,
} from "../../domain/review/history/rounds.js";
import {
  compareSnapshots,
  type Snapshot,
} from "../../domain/review/history/snapshots.js";
import { sha256 } from "./diff.js";
import { eventCursor, sameEvidence } from "./encoding.js";

type Event<Kind extends HistoryEvent["kind"]> = Extract<
  HistoryEvent,
  { kind: Kind }
>;

type CompletedAttempt = Readonly<{
  started: Event<"attempt-started">;
  completed: Event<"attempt-completed">;
}>;

type Effect = Event<
  "attempt-started" | "check-started" | "edit-intent" | "approval-intent"
>;

export function cursorFor(
  identity: HistoryIdentity,
  records: readonly HistoryRecord[],
): HistoryCursor {
  return Object.freeze({
    sequence: records.length,
    digest: sha256(encode(eventCursor(identity, records))),
  });
}

function sameStep(left: HistoryEvent, right: HistoryEvent) {
  return left.phase === right.phase && left.round === right.round;
}

function agreesWithAttempt(
  observation: ReviewObservation["attempt"],
  { started, completed }: CompletedAttempt,
) {
  return (
    started.role === observation.role &&
    completed.status === "completed" &&
    (observation.status == null || observation.status === completed.status) &&
    observation.usageKnown === completed.usageKnown &&
    (observation.utc === undefined || observation.utc === started.utc) &&
    (observation.requested === undefined ||
      sameEvidence(observation.requested, started.requested)) &&
    (observation.observed === undefined ||
      sameEvidence(observation.observed, completed.observed))
  );
}

function pathsBetween(before: Snapshot, after: Snapshot) {
  const left = new Map(before.files.map((file) => [file.path, file]));
  const right = new Map(after.files.map((file) => [file.path, file]));
  return [...new Set([...left.keys(), ...right.keys()])]
    .filter(
      (path) => !sameEvidence(left.get(path) ?? null, right.get(path) ?? null),
    )
    .sort();
}

class Timeline {
  readonly #snapshots = new Map<string, Snapshot>();
  readonly #baselines = new Map<HistoryEvent["phase"], Snapshot>();
  readonly #latestSnapshots = new Map<HistoryEvent["phase"], Snapshot>();
  readonly #pending = new Map<string, Effect>();
  readonly #completedAttempts = new Map<string, CompletedAttempt>();
  readonly #checks = new Map<string, Event<"check-completed">>();
  readonly #reviewChecks = new Map<string, Event<"check-completed">>();
  readonly #authors = new Map<string, Event<"author-response">>();
  readonly #reviews = { plan: [] as ReviewRound[], code: [] as ReviewRound[] };
  readonly #effects = new Set<string>();
  #declined = false;
  readonly #identity: HistoryIdentity;

  constructor(identity: HistoryIdentity) {
    this.#identity = identity;
  }

  get pending(): readonly HistoryEvent[] {
    return [...this.#pending.values()];
  }

  #saveSnapshot(snapshot: Snapshot, event: HistoryEvent) {
    if (
      snapshot.scope.artifact !== event.phase ||
      snapshot.scope.runId !== this.#identity.runId ||
      !sameEvidence(snapshot.pin, this.#identity.pin)
    )
      return false;
    if (
      snapshot.approvedPlanRef !== null &&
      !this.#currentReviewedPlan(snapshot.approvedPlanRef)
    )
      return false;
    const baseline = this.#baselines.get(event.phase);
    if (snapshot.baselineRef === null) {
      if (baseline || event.round !== 0) return false;
      this.#baselines.set(event.phase, snapshot);
    } else {
      if (!baseline || event.round !== this.#reviews[event.phase].length + 1)
        return false;
      const parent = this.#reviews[event.phase].at(-1);
      const previous = parent ? this.#snapshots.get(parent.candidateRef) : null;
      if (
        previous === undefined ||
        compareSnapshots({ baseline, previous, current: snapshot }).kind !==
          "compared"
      )
        return false;
    }
    this.#snapshots.set(snapshot.ref, snapshot);
    this.#latestSnapshots.set(event.phase, snapshot);
    return true;
  }

  #currentReviewedPlan(ref: string) {
    return (
      this.#reviews.plan.at(-1)?.candidateRef === ref &&
      this.#latestSnapshots.get("plan")?.ref === ref
    );
  }

  #candidate(event: HistoryEvent, ref: string) {
    const candidate = this.#snapshots.get(ref);
    return candidate?.scope.artifact === event.phase ? candidate : null;
  }

  #start(id: string, event: Effect) {
    if (this.#pending.size > 0 || this.#effects.has(id)) return false;
    this.#effects.add(id);
    this.#pending.set(id, event);
    if (
      event.kind === "attempt-started" &&
      event.candidateRef !== null &&
      (event.role === "codeReviewer" || event.role === "planReviewer")
    ) {
      const check = this.#checks.get(event.candidateRef);
      if (check && sameStep(check, event))
        this.#reviewChecks.set(event.attemptId, check);
    }
    return true;
  }

  #review(event: Event<"review-recorded">) {
    const { review } = event;
    const candidate = this.#candidate(event, review.candidateRef);
    if (
      !candidate ||
      candidate.baselineRef === null ||
      this.#latestSnapshots.get(event.phase)?.ref !== candidate.ref ||
      review.phase !== event.phase ||
      review.round !== event.round ||
      !sameEvidence(candidate.scope, review.scope) ||
      candidate.parentRef !== review.parentRef
    )
      return false;
    const files = Object.fromEntries(
      candidate.files.map(({ path, content }) => [path, content]),
    );
    if (candidate.plan !== null)
      files["plan.json"] = JSON.stringify(candidate.plan, null, 2);
    if (!matchesRecordedSource(review, files, sha256)) return false;
    const reviewer = review.attempts.at(-1);
    const check = reviewer && this.#reviewChecks.get(reviewer.id);
    if (
      review.check &&
      (!check ||
        check !== this.#checks.get(candidate.ref) ||
        !sameStep(check, event) ||
        review.check.candidateRef !== check.candidateRef ||
        review.check.passed !== check.passed ||
        review.check.output !== check.output)
    )
      return false;
    if (event.phase === "code" && !review.check) return false;
    const expectedRole =
      event.phase === "plan" ? "planReviewer" : "codeReviewer";
    if (
      reviewer?.role !== expectedRole ||
      !review.attempts.every((observation) => {
        const { id } = observation;
        const attempt = this.#completedAttempts.get(id);
        return (
          attempt &&
          agreesWithAttempt(observation, attempt) &&
          sameStep(attempt.started, event) &&
          (id !== reviewer.id || attempt.started.candidateRef === candidate.ref)
        );
      })
    )
      return false;
    const rounds = this.#reviews[event.phase];
    const authorAttempt =
      review.attempts.length === 2 ? review.attempts[0] : null;
    if (authorAttempt) {
      const response = this.#authors.get(authorAttempt.id);
      if (
        !response ||
        !sameStep(response, event) ||
        response.author.candidateRef !== candidate.ref
      )
        return false;
      const prepared = prepareReview(
        {
          scope: review.scope,
          rounds,
          candidate: {
            scope: review.scope,
            ref: candidate.ref,
            parentRef: candidate.parentRef,
            files,
            delta: [],
            check: review.check,
          },
          author: response.author,
        },
        sha256,
      );
      if (
        prepared.kind !== "prepared" ||
        !prepared.author ||
        !sameEvidence(prepared.author.attempt, authorAttempt) ||
        !sameEvidence(prepared.author.responses, review.responses) ||
        prepared.author.summary !== review.authorSummary
      )
        return false;
    } else if (
      [...this.#authors.values()].some(
        (response) =>
          sameStep(response, event) &&
          response.author.candidateRef === candidate.ref,
      )
    )
      return false;
    if (validateRecordedHistory([...rounds, review]).kind !== "validated")
      return false;
    rounds.push(review);
    return true;
  }

  observe(event: HistoryEvent, snapshots: ReadonlyMap<string, Snapshot>) {
    if (this.#declined && event.kind !== "stopped") return false;
    switch (event.kind) {
      case "snapshot": {
        const snapshot = snapshots.get(event.candidateRef);
        return (
          snapshot !== undefined &&
          !this.#snapshots.has(snapshot.ref) &&
          this.#saveSnapshot(snapshot, event)
        );
      }
      case "attempt-started":
        return (
          (event.candidateRef === null ||
            this.#candidate(event, event.candidateRef) !== null) &&
          this.#start(`attempt:${event.attemptId}`, event)
        );
      case "attempt-completed": {
        const key = `attempt:${event.attemptId}`;
        const started = this.#pending.get(key);
        if (started?.kind !== "attempt-started" || !sameStep(started, event))
          return false;
        this.#completedAttempts.set(event.attemptId, {
          started,
          completed: event,
        });
        return this.#pending.delete(key);
      }
      case "check-started":
        return (
          this.#candidate(event, event.candidateRef)?.recipe === event.recipe &&
          this.#start(`check:${event.checkId}`, event)
        );
      case "check-completed": {
        const key = `check:${event.checkId}`;
        const started = this.#pending.get(key);
        if (
          started?.kind !== "check-started" ||
          !sameStep(started, event) ||
          started.candidateRef !== event.candidateRef
        )
          return false;
        this.#checks.set(event.candidateRef, event);
        return this.#pending.delete(key);
      }
      case "edit-intent":
        return (
          event.phase === "code" &&
          this.#latestSnapshots.get("code")?.ref === event.candidateRef &&
          this.#start(`edit:${event.editId}`, event)
        );
      case "edit-observed": {
        const key = `edit:${event.editId}`;
        const intent = this.#pending.get(key);
        if (intent?.kind !== "edit-intent" || !sameStep(intent, event))
          return false;
        const before = this.#candidate(event, intent.candidateRef);
        const after = snapshots.get(event.candidateRef);
        return (
          before !== null &&
          this.#latestSnapshots.get(event.phase)?.ref === before.ref &&
          after !== undefined &&
          event.paths.every((path) => intent.paths.includes(path)) &&
          sameEvidence(pathsBetween(before, after), [...event.paths].sort()) &&
          this.#saveSnapshot(after, event) &&
          this.#pending.delete(key)
        );
      }
      case "author-response": {
        const { candidateRef, attempt } = event.author;
        const call = this.#completedAttempts.get(attempt.id);
        if (
          !this.#candidate(event, candidateRef) ||
          !call ||
          !agreesWithAttempt(attempt, call) ||
          attempt.role !== (event.phase === "plan" ? "planner" : "corrector") ||
          !sameStep(call.started, event) ||
          this.#authors.has(attempt.id) ||
          this.#reviews[event.phase].some(({ round }) => round === event.round)
        )
          return false;
        this.#authors.set(attempt.id, event);
        return true;
      }
      case "review-recorded":
        return this.#review(event);
      case "approval-intent":
        return (
          event.phase === "plan" &&
          this.#currentReviewedPlan(event.planRef) &&
          this.#start(`approval:${event.planRef}`, event)
        );
      case "approval-observed": {
        const key = `approval:${event.planRef}`;
        const intent = this.#pending.get(key);
        if (intent?.kind !== "approval-intent" || !sameStep(intent, event))
          return false;
        this.#declined = event.decision === "declined";
        return this.#pending.delete(key);
      }
      case "workspace-refused":
      case "stopped":
        return true;
    }
  }

  hasEverySnapshot(snapshots: readonly Snapshot[]) {
    return (
      this.#snapshots.size === snapshots.length &&
      [...this.#snapshots.keys()].every(
        (ref, index) => snapshots[index]?.ref === ref,
      )
    );
  }
}

export function reconstruct(
  identity: HistoryIdentity,
  records: readonly HistoryRecord[],
  snapshots: readonly Snapshot[],
): HistoryCheckpoint | null {
  const timeline = new Timeline(identity);
  const available = new Map(
    snapshots.map((snapshot) => [snapshot.ref, snapshot]),
  );
  const keys = new Set<string>();
  let previous: HistoryEvent | undefined;
  for (const [index, { sequence, event }] of records.entries()) {
    if (
      sequence !== index + 1 ||
      keys.has(event.key) ||
      previous?.kind === "stopped" ||
      (previous &&
        (previous.utc > event.utc ||
          (previous.phase === "code" && event.phase === "plan") ||
          (previous.phase === event.phase && previous.round > event.round))) ||
      !timeline.observe(event, available)
    )
      return null;
    keys.add(event.key);
    previous = event;
  }
  return timeline.hasEverySnapshot(snapshots)
    ? Object.freeze({
        identity,
        records: Object.freeze(records.map((row) => Object.freeze(row))),
        snapshots: Object.freeze([...snapshots]),
        cursor: cursorFor(identity, records),
        pending: Object.freeze(timeline.pending),
      })
    : null;
}
