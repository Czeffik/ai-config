import type { ReviewAttempt } from "../../domain/local-review-history.js";
import {
  exactResponses,
  outstanding,
  requestsOwnerChoice,
  type ReviewRound as PolicyRound,
} from "../../domain/local-review-policy.js";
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
import { decodePlanExclusions, eventCursor, sameEvidence } from "./encoding.js";

type Event<Kind extends HistoryEvent["kind"]> = Extract<
  HistoryEvent,
  { kind: Kind }
>;

type CompletedAttempt = Readonly<{
  started: Event<"attempt-started">;
  completed: Event<"attempt-completed">;
}>;

type Selection = Event<"snapshot" | "edit-observed">;
type PolicyReview = Readonly<{
  event: Event<"policy-review">;
  snapshot: Selection;
  check: Event<"check-completed"> | undefined;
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

function agreesWithPolicyAttempt(
  observation: ReviewAttempt,
  { started, completed }: CompletedAttempt,
) {
  return (
    started.role === observation.role &&
    completed.status === "completed" &&
    observation.status === completed.status &&
    observation.usageKnown === completed.usageKnown
  );
}

function matchesPolicyCheck(
  subject: PolicyRound["subject"],
  check: Event<"check-completed">,
) {
  if (!subject.check) return false;
  const { evidenceRef, ...evidence } = subject.check;
  return (
    check.passed === evidence.passed &&
    check.output === evidence.output &&
    evidenceRef ===
      `check:${sha256(encode(JSON.stringify([subject.candidateRef, evidence])))}`
  );
}

function preservesEvidence<T>(prior: readonly T[], current: readonly T[]) {
  return (
    current.length >= prior.length &&
    prior.every((entry, index) => sameEvidence(entry, current[index]))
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
  readonly #latestSnapshots = new Map<HistoryEvent["phase"], Selection>();
  readonly #attemptSnapshots = new Map<string, Selection>();
  readonly #checkSnapshots = new Map<string, Selection>();
  readonly #pending = new Map<string, Effect>();
  readonly #completedAttempts = new Map<string, CompletedAttempt>();
  readonly #checks = new Map<string, Event<"check-completed">>();
  readonly #latestCheck = new Map<
    HistoryEvent["phase"],
    Event<"check-completed">
  >();
  readonly #reviewChecks = new Map<string, Event<"check-completed">>();
  readonly #authors = new Map<string, Event<"author-response">>();
  readonly #reviews = { plan: [] as ReviewRound[], code: [] as ReviewRound[] };
  readonly #policyResponses = new Map<string, Event<"policy-responses">>();
  readonly #policyReviews = {
    plan: [] as PolicyReview[],
    code: [] as PolicyReview[],
  };
  readonly #effects = new Set<string>();
  #reviewFormat: "legacy" | "policy" | null = null;
  #declined = false;
  #approvedPlanRef: string | null = null;
  #correctionWithheld = false;
  readonly #identity: HistoryIdentity;

  constructor(identity: HistoryIdentity) {
    this.#identity = identity;
  }

  get pending(): readonly HistoryEvent[] {
    return [...this.#pending.values()];
  }

  #roundCount(phase: HistoryEvent["phase"]) {
    return this.#reviews[phase].length + this.#policyReviews[phase].length;
  }

  #reviewedRef(phase: HistoryEvent["phase"]) {
    return (
      this.#policyReviews[phase].at(-1)?.event.candidateRef ??
      this.#reviews[phase].at(-1)?.candidateRef
    );
  }

  #saveSnapshot(snapshot: Snapshot, event: Selection) {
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
      if (!baseline || event.round !== this.#roundCount(event.phase) + 1)
        return false;
      const parent = this.#reviewedRef(event.phase);
      const previous = parent ? this.#snapshots.get(parent) : null;
      if (
        previous === undefined ||
        compareSnapshots({ baseline, previous, current: snapshot }).kind !==
          "compared"
      )
        return false;
    }
    this.#snapshots.set(snapshot.ref, snapshot);
    this.#latestSnapshots.set(event.phase, event);
    return true;
  }

  #currentReviewedPlan(ref: string) {
    return (
      this.#reviewedRef("plan") === ref &&
      this.#latestSnapshots.get("plan")?.candidateRef === ref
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
    const selected = this.#latestSnapshots.get(event.phase);
    if (
      event.kind === "check-started" &&
      selected?.candidateRef === event.candidateRef
    )
      this.#checkSnapshots.set(event.checkId, selected);
    if (event.kind === "attempt-started" && event.candidateRef !== null) {
      if (selected?.candidateRef === event.candidateRef)
        this.#attemptSnapshots.set(event.attemptId, selected);
      if (event.role === "codeReviewer" || event.role === "planReviewer") {
        const check = this.#checks.get(event.candidateRef);
        const prior = this.#policyReviews[event.phase].at(-1);
        const repeated =
          prior &&
          prior.snapshot === selected &&
          prior.check === check &&
          prior.event.round + 1 === event.round;
        if (check && (sameStep(check, event) || repeated))
          this.#reviewChecks.set(event.attemptId, check);
      }
    }
    return true;
  }

  #review(event: Event<"review-recorded">) {
    if (this.#reviewFormat === "policy") return false;
    const { review } = event;
    const candidate = this.#candidate(event, review.candidateRef);
    if (
      !candidate ||
      candidate.baselineRef === null ||
      this.#latestSnapshots.get(event.phase)?.candidateRef !== candidate.ref ||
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
    this.#reviewFormat = "legacy";
    return true;
  }

  #approvedExclusions(candidate: Snapshot) {
    const ref = candidate.approvedPlanRef;
    const plan =
      ref && ref === this.#approvedPlanRef && this.#snapshots.get(ref);
    // A plan with release exclusions only permits an affirmative demonstration approval.
    return plan ? decodePlanExclusions(plan.plan) : [];
  }

  #policyResponse(event: Event<"policy-responses">) {
    const { phase, candidateRef, attemptId, responses, withheldPaths } = event;
    const selected = this.#latestSnapshots.get(phase);
    const candidate = this.#candidate(event, candidateRef);
    const call = this.#completedAttempts.get(attemptId);
    const prior = this.#policyReviews[phase].at(-1)?.event;
    const before = this.#attemptSnapshots.get(attemptId);
    const expectedRole = phase === "plan" ? "planner" : "corrector";
    const comments = outstanding(prior?.evaluation.comments ?? []);
    if (
      this.#reviewFormat === "legacy" ||
      this.#pending.size > 0 ||
      event.round !== this.#roundCount(phase) + 1 ||
      selected?.candidateRef !== candidateRef ||
      !candidate ||
      candidate.baselineRef === null ||
      !call ||
      !before ||
      call.started.role !== expectedRole ||
      call.completed.status !== "completed" ||
      !sameStep(call.started, event) ||
      before.candidateRef !==
        (prior?.candidateRef ?? this.#baselines.get(phase)?.ref) ||
      [...this.#policyResponses.values()].some((saved) =>
        sameStep(saved, event),
      ) ||
      !exactResponses(comments, responses)
    )
      return false;
    if (withheldPaths !== undefined) {
      if (phase !== "code" || before !== selected) return false;
      const exclusions = this.#approvedExclusions(candidate);
      const needsOwner = responses.some((response) => {
        const comment = comments.find(({ id }) => id === response.id);
        return (
          comment?.material &&
          requestsOwnerChoice(comment, response, exclusions)
        );
      });
      if (!needsOwner) return false;
    } else if (
      before.candidateRef === candidateRef &&
      responses.some(({ decision }) => decision === "fixed")
    ) {
      return false;
    }
    this.#policyResponses.set(attemptId, event);
    this.#correctionWithheld = withheldPaths !== undefined;
    this.#reviewFormat = "policy";
    return true;
  }

  #policyAttributions(
    event: Event<"policy-review">,
    currentReplies: Event<"policy-responses"> | undefined,
  ) {
    const { phase, evaluation } = event;
    const rounds = [
      ...this.#policyReviews[phase].map((saved) => saved.event),
      event,
    ];
    const reviewAt = (round: number) => rounds[round - 1];
    const responseIds = new Set(currentReplies?.responses.map(({ id }) => id));
    const findings = new Set(evaluation.review.findings.map(({ id }) => id));
    const rechecks = new Set(evaluation.review.rechecks.map(({ id }) => id));
    if (
      findings.size !== evaluation.review.findings.length ||
      rechecks.size !== evaluation.review.rechecks.length
    )
      return false;
    const priorComments = new Map(
      rounds
        .at(-2)
        ?.evaluation.comments.map((comment) => [comment.id, comment]),
    );
    const commentIds = new Set<string>();
    const aliases = new Set<string>();
    const duplicateKeys = new Set<string>();
    for (const comment of evaluation.comments) {
      const prior = priorComments.get(comment.id);
      if (
        prior &&
        (prior.duplicateKey !== comment.duplicateKey ||
          !preservesEvidence(prior.aliases, comment.aliases) ||
          !preservesEvidence(prior.reports, comment.reports) ||
          !preservesEvidence(prior.responses, comment.responses) ||
          !preservesEvidence(prior.rechecks, comment.rechecks))
      )
        return false;
      if (
        commentIds.has(comment.id) ||
        duplicateKeys.has(comment.duplicateKey) ||
        !comment.reports.length ||
        !comment.aliases.includes(comment.id) ||
        !comment.aliases.every((alias) => {
          if (aliases.has(alias)) return false;
          aliases.add(alias);
          return comment.reports.some(({ finding }) => finding.id === alias);
        })
      )
        return false;
      commentIds.add(comment.id);
      duplicateKeys.add(comment.duplicateKey);
      for (const { finding, subject } of comment.reports) {
        const origin = reviewAt(subject.round)?.evaluation;
        if (
          !origin ||
          !sameEvidence(origin.subject, subject) ||
          !comment.aliases.includes(finding.id) ||
          finding.duplicateKey !== comment.duplicateKey ||
          !origin.review.findings.some((report) =>
            sameEvidence(report, finding),
          ) ||
          (subject.round === event.round && !findings.delete(finding.id))
        )
          return false;
      }
      for (const { result, subject } of comment.rechecks) {
        const origin = reviewAt(subject.round)?.evaluation;
        if (
          !origin ||
          !sameEvidence(origin.subject, subject) ||
          result.id !== comment.id ||
          !origin.review.rechecks.some((recheck) =>
            sameEvidence(recheck, result),
          ) ||
          (subject.round === event.round && !rechecks.delete(result.id))
        )
          return false;
      }
      for (const reply of comment.responses) {
        if (reply.response.id !== comment.id) return false;
        if (reply.author === "operator") continue;
        const call = this.#completedAttempts.get(reply.author.attemptId);
        if (
          !call ||
          call.started.phase !== phase ||
          call.started.round > event.round ||
          !agreesWithPolicyAttempt(reply.author, call)
        )
          return false;
        if (reply.criterion) {
          if (
            call.started.taskId !== reply.criterion.taskId ||
            !["planner", "implementer", "corrector"].includes(call.started.role)
          )
            return false;
          continue;
        }
        const explicit = this.#policyResponses.get(reply.author.attemptId);
        const reviewed = explicit && reviewAt(explicit.round);
        if (
          !explicit ||
          !reviewed ||
          explicit.candidateRef !== reviewed.candidateRef ||
          reply.candidateRef !== reviewed.evaluation.subject.candidateRef ||
          !explicit.responses.some((answer) =>
            sameEvidence(answer, reply.response),
          )
        )
          return false;
        if (explicit === currentReplies) responseIds.delete(reply.response.id);
      }
    }
    return (
      responseIds.size === 0 &&
      findings.size === 0 &&
      rechecks.size === 0 &&
      [...priorComments.keys()].every((id) => commentIds.has(id))
    );
  }

  #policyReview(event: Event<"policy-review">) {
    const {
      phase,
      round,
      candidateRef,
      attemptId,
      evaluation: { subject },
    } = event;
    const selected = this.#latestSnapshots.get(phase);
    const candidate = this.#candidate(event, candidateRef);
    const call = this.#completedAttempts.get(attemptId);
    const prior = this.#policyReviews[phase].at(-1);
    const logicalBaseline = prior ?? this.#policyReviews.plan.at(-1);
    const expectedRole = phase === "plan" ? "planReviewer" : "codeReviewer";
    if (
      this.#reviewFormat === "legacy" ||
      this.#pending.size > 0 ||
      round !== this.#roundCount(phase) + 1 ||
      !selected ||
      selected.candidateRef !== candidateRef ||
      !candidate ||
      candidate.baselineRef === null ||
      subject.phase !== phase ||
      subject.round !== round ||
      !subject.candidateRef.startsWith(
        phase === "plan" ? "plan:" : "candidate:",
      ) ||
      (logicalBaseline &&
        subject.baselineRef !==
          logicalBaseline.event.evaluation.subject.baselineRef) ||
      (prior?.snapshot === selected &&
        subject.candidateRef !== prior.event.evaluation.subject.candidateRef) ||
      !call ||
      !sameStep(call.started, event) ||
      this.#attemptSnapshots.get(attemptId) !== selected ||
      attemptId !== subject.attempt.attemptId ||
      subject.attempt.role !== expectedRole ||
      !agreesWithPolicyAttempt(subject.attempt, call)
    )
      return false;
    const check = this.#reviewChecks.get(attemptId);
    if (phase === "code") {
      if (
        !check ||
        check !== this.#latestCheck.get(phase) ||
        this.#checkSnapshots.get(check.checkId) !== selected ||
        !matchesPolicyCheck(subject, check)
      )
        return false;
    } else if (subject.check !== null) return false;
    const author = [...this.#policyResponses.values()].find((response) =>
      sameStep(response, event),
    );
    if (
      (author && author.candidateRef !== candidateRef) ||
      !this.#policyAttributions(event, author)
    )
      return false;
    this.#policyReviews[phase].push({ event, snapshot: selected, check });
    this.#reviewFormat = "policy";
    return true;
  }

  observe(event: HistoryEvent, snapshots: ReadonlyMap<string, Snapshot>) {
    if (this.#declined && event.kind !== "stopped") return false;
    if (
      this.#correctionWithheld &&
      (event.kind !== "stopped" || event.possiblePaths.length > 0)
    )
      return false;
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
        if (
          started?.kind !== "attempt-started" ||
          !sameStep(started, event) ||
          (event.status === "not-started" &&
            (event.usageKnown !== null || event.observed !== null))
        )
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
        this.#latestCheck.set(event.phase, event);
        return this.#pending.delete(key);
      }
      case "edit-intent":
        return (
          event.phase === "code" &&
          this.#latestSnapshots.get("code")?.candidateRef ===
            event.candidateRef &&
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
          this.#latestSnapshots.get(event.phase)?.candidateRef === before.ref &&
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
          this.#reviewFormat === "policy" ||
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
        this.#reviewFormat = "legacy";
        return true;
      }
      case "review-recorded":
        return this.#review(event);
      case "policy-responses":
        return this.#policyResponse(event);
      case "policy-review":
        return this.#policyReview(event);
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
        if (event.decision === "approved")
          this.#approvedPlanRef = event.planRef;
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
