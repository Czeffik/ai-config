import { freeze } from "../../contract-values.js";
import {
  containsHistoryCredential,
  boundedEvidence,
  byteLength,
  encode,
  historyLimits,
  safeText,
  sha256Digest,
  type Sha256,
} from "./bounds.js";
import {
  assignFindings,
  indexAliases,
  type Origin,
  reportKey,
} from "./findings.js";
import {
  parseAuthor,
  parseReview,
  type Recheck,
  type Response,
  type ReviewObservation,
} from "./observations.js";

export type { ReviewObservation } from "./observations.js";

export type HistoryScope = Readonly<{
  runId: string;
  milestone: string;
  artifact: "plan" | "code";
  requirement: string;
  criteria: readonly string[];
}>;
export type CheckEvidence = Readonly<{
  candidateRef: string;
  passed: boolean;
  output: string;
}>;
type Change = Readonly<{
  path: string;
  before: string | null;
  after: string | null;
  metadataOnly?: boolean;
}>;
export type CandidateEvidence = Readonly<{
  scope: HistoryScope;
  ref: string;
  parentRef: string | null;
  files: Readonly<Record<string, string>>;
  delta: readonly Change[];
  check: CheckEvidence | null;
}>;
export type ReviewRound = Readonly<{
  phase: HistoryScope["artifact"];
  scope: HistoryScope;
  round: number;
  candidateRef: string;
  parentRef: string | null;
  findings: readonly Origin[];
  sourceDigest: string;
  responses: readonly Response[];
  rechecks: readonly Recheck[];
  risks: readonly string[];
  check: CheckEvidence | null;
  attempts: readonly ReviewObservation["attempt"][];
  authorSummary?: string;
}>;
export type Thread = Readonly<{
  origin: Origin;
  originSourceDigest: string;
  latestReport: Readonly<{ origin: Origin; candidateRef: string }> | null;
  response: Response | null;
  previousResponse: Response | null;
  previousRecheck: Recheck | null;
  previousResponseCandidateRef: string | null;
  previousRecheckCandidateRef: string | null;
}>;
type PrepareInput = Readonly<{
  scope: HistoryScope;
  rounds: readonly ReviewRound[];
  candidate: CandidateEvidence;
  author?: unknown;
}>;

type RefusalReason =
  | "candidate-scope-mismatch"
  | "invalid-ancestry"
  | "check-candidate-mismatch"
  | "invalid-delta"
  | "unsafe-evidence"
  | "history-bound-exceeded"
  | "invalid-history"
  | "conflicting-finding-alias"
  | "invalid-author-observation"
  | "foreign-response"
  | "duplicate-response"
  | "invalid-review-observation"
  | "review-candidate-mismatch"
  | "review-attempt-not-independent"
  | "foreign-recheck"
  | "duplicate-recheck"
  | "missing-recheck"
  | "unverified-resolution";
function refuse(reason: RefusalReason) {
  return Object.freeze({ kind: "refused" as const, reason });
}

export function sameScopeIdentity(left: HistoryScope, right: HistoryScope) {
  return (
    left.runId === right.runId &&
    left.milestone === right.milestone &&
    left.artifact === right.artifact &&
    left.requirement === right.requirement
  );
}

function sameScope(left: HistoryScope, right: HistoryScope) {
  return (
    sameScopeIdentity(left, right) &&
    (left.artifact === "plan" ||
      (left.criteria.length === right.criteria.length &&
        left.criteria.every(
          (criterion, index) => criterion === right.criteria[index],
        )))
  );
}

function validateCandidate({ scope, rounds, candidate }: PrepareInput) {
  if (
    !sameScope(scope, candidate.scope) ||
    rounds.some(
      (round) =>
        !sameScope(scope, round.scope) || round.phase !== scope.artifact,
    )
  )
    return refuse("candidate-scope-mismatch");
  if (
    !candidate.ref.trim() ||
    candidate.parentRef !== (rounds.at(-1)?.candidateRef ?? null) ||
    rounds.some(
      (round, index) =>
        round.round !== index + 1 ||
        round.parentRef !== (rounds[index - 1]?.candidateRef ?? null),
    )
  )
    return refuse("invalid-ancestry");
  if (
    (scope.artifact === "code" && !candidate.check) ||
    (candidate.check && candidate.check.candidateRef !== candidate.ref)
  )
    return refuse("check-candidate-mismatch");
  if (
    new Set(candidate.delta.map(({ path }) => path)).size !==
      candidate.delta.length ||
    candidate.delta.some(
      ({ path, before, after, metadataOnly }) =>
        (before === after) !== (metadataOnly === true) ||
        after !==
          (Object.hasOwn(candidate.files, path) ? candidate.files[path] : null),
    )
  )
    return refuse("invalid-delta");
  if (containsHistoryCredential({ scope, rounds, candidate }))
    return refuse("unsafe-evidence");
  if (
    rounds.some((round) => !boundedRound(round)) ||
    !boundedCheck(candidate.check)
  )
    return refuse("history-bound-exceeded");
  return { kind: "validated" as const };
}

function boundedCheck(check: CheckEvidence | null) {
  return (
    !check ||
    (safeText(check.output) && byteLength(check.output) <= historyLimits.output)
  );
}

function boundedRound(round: ReviewRound) {
  const { check, ...exchange } = round;
  return boundedCheck(check) && boundedEvidence(exchange);
}

function prepareAuthor(
  author: unknown,
  candidate: CandidateEvidence,
  rounds: readonly ReviewRound[],
  aliases: ReadonlyMap<string, Origin>,
) {
  if (author === undefined) return { kind: "validated" as const, author: null };
  const parsed = parseAuthor(author);
  const expectedRole =
    candidate.scope.artifact === "plan" ? "planner" : "corrector";
  if (
    !parsed.success ||
    rounds.length === 0 ||
    parsed.data.candidateRef !== candidate.ref ||
    parsed.data.attempt.role !== expectedRole ||
    rounds.some((round) =>
      round.attempts.some(({ id }) => id === parsed.data.attempt.id),
    )
  )
    return refuse("invalid-author-observation");
  if (containsHistoryCredential(parsed.data)) return refuse("unsafe-evidence");

  if (!boundedEvidence(parsed.data)) return refuse("history-bound-exceeded");
  const responses: Response[] = [];
  const ids = new Set<string>();
  for (const response of parsed.data.responses) {
    const id = aliases.get(response.id)?.id;
    if (!id) return refuse("foreign-response");
    if (ids.has(id)) return refuse("duplicate-response");
    ids.add(id);
    responses.push({
      ...response,
      id,
      ...(response.id === id ? {} : { sourceId: response.id }),
    });
  }
  return { kind: "validated" as const, author: { ...parsed.data, responses } };
}

function latestById<T extends { readonly id: string }>(entries: readonly T[]) {
  return new Map(entries.map((entry) => [entry.id, entry]));
}

export function reviewThreads(
  rounds: readonly ReviewRound[],
  responses: readonly Response[] = [],
): readonly Thread[] {
  const origins = new Map<
    string,
    Readonly<{ origin: Origin; sourceDigest: string }>
  >();
  const latestReports = new Map<
    string,
    Readonly<{ origin: Origin; candidateRef: string }>
  >();
  for (const { findings, sourceDigest, candidateRef } of rounds) {
    for (const finding of findings) {
      if (!origins.has(finding.id))
        origins.set(finding.id, { origin: finding, sourceDigest });
      latestReports.set(finding.id, { origin: finding, candidateRef });
    }
  }
  const recentResponses = latestById(responses);
  const previousResponses = latestById(
    rounds.flatMap(({ responses, candidateRef }) =>
      responses.map((response) => ({
        id: response.id,
        response,
        candidateRef,
      })),
    ),
  );
  const previousRechecks = latestById(
    rounds.flatMap(({ rechecks, candidateRef }) =>
      rechecks.map((recheck) => ({ id: recheck.id, recheck, candidateRef })),
    ),
  );
  return [...origins.values()].map(({ origin, sourceDigest }) => {
    const latest = latestReports.get(origin.id);
    return {
      origin,
      originSourceDigest: sourceDigest,
      latestReport:
        latest && reportKey(latest.origin.finding) !== reportKey(origin.finding)
          ? latest
          : null,
      response: recentResponses.get(origin.id) ?? null,
      previousResponse: previousResponses.get(origin.id)?.response ?? null,
      previousResponseCandidateRef:
        previousResponses.get(origin.id)?.candidateRef ?? null,
      previousRecheck: previousRechecks.get(origin.id)?.recheck ?? null,
      previousRecheckCandidateRef:
        previousRechecks.get(origin.id)?.candidateRef ?? null,
    };
  });
}

function sourceDigest(files: CandidateEvidence["files"], sha256: Sha256) {
  const entries = Object.keys(files)
    .sort()
    .map((path) => [path, files[path]]);
  return sha256(encode(JSON.stringify(entries)));
}

export function prepareReview(input: PrepareInput, sha256: Sha256) {
  const validated = validateCandidate(input);
  if (validated.kind === "refused") return validated;
  const { scope, candidate, rounds } = input;
  const history = validateHistory(rounds);
  if (history.kind === "refused") return history;
  const reply = prepareAuthor(input.author, candidate, rounds, history.aliases);
  if (reply.kind === "refused") return reply;
  const threads = reviewThreads(rounds, reply.author?.responses);
  const digest = sourceDigest(candidate.files, sha256);
  if (!sha256Digest.test(digest)) return refuse("invalid-delta");
  return freeze(
    structuredClone({
      kind: "prepared" as const,
      packet: {
        scope,
        round: rounds.length + 1,
        candidateRef: candidate.ref,
        parentRef: candidate.parentRef,
        files: candidate.files,
        delta: candidate.delta,
        sourceDigest: digest,
        check: candidate.check,
        threads,
      },
      author: reply.author,
      earlierOrigins: rounds.flatMap(({ findings }) => findings),
      previousAttemptIds: rounds.flatMap(({ attempts }) =>
        attempts.map(({ id }) => id),
      ),
    }),
  );
}
export type PreparedReview = Extract<
  ReturnType<typeof prepareReview>,
  { kind: "prepared" }
>;

function isMaterial({ finding }: Origin) {
  return finding.priority !== "nice-to-have";
}

function citesPath(text: string, path: string) {
  return text
    .split(/[\s()[\]{}"'\x60,<>]+/)
    .some(
      (citation) =>
        citation === path ||
        citation.startsWith(`${path}#`) ||
        citation.startsWith(`${path}:`),
    );
}

function completeLines(content: string, excerpt: string) {
  const candidate = content.replaceAll("\r\n", "\n");
  const lines = excerpt.replaceAll("\r\n", "\n").replace(/\n$/, "");
  return `\n${candidate}\n`.includes(`\n${lines}\n`);
}

function supportsContest(
  response: Response,
  evidence: NonNullable<Recheck["evidence"]>,
  reason: string,
) {
  const { path, excerpt } = evidence;
  const quote = excerpt.replaceAll("\r\n", "\n").trim();
  const citation = response.evidence.replaceAll("\r\n", "\n");
  return (
    citesPath(citation, path) &&
    citation.includes(quote) &&
    reason.replaceAll("\r\n", "\n").trim() !== quote
  );
}

function citesCurrentEvidence(
  files: CandidateEvidence["files"],
  recheck: Recheck,
) {
  const evidence = recheck.evidence;
  if (!evidence || !Object.hasOwn(files, evidence.path)) return false;
  const content = files[evidence.path];
  return content !== undefined && completeLines(content, evidence.excerpt);
}

function supportsResolution(
  subject: Pick<PreparedReview["packet"], "scope" | "check" | "sourceDigest">,
  thread: Thread,
  recheck: Recheck,
) {
  if (!recheck.evidence) return false;
  const response = thread.response ?? thread.previousResponse;
  if (response?.decision === "declined" && response.disputed)
    return supportsContest(response, recheck.evidence, recheck.reason);
  return (
    (!isMaterial(thread.origin) ||
      subject.sourceDigest !== thread.originSourceDigest) &&
    (subject.scope.artifact === "plan" || subject.check?.passed === true)
  );
}

export function matchesRecordedSource(
  round: ReviewRound,
  files: CandidateEvidence["files"],
  sha256: Sha256,
) {
  return (
    round.sourceDigest === sourceDigest(files, sha256) &&
    round.rechecks.every(
      (recheck) =>
        recheck.decision !== "resolved" || citesCurrentEvidence(files, recheck),
    )
  );
}

function contradictsResolution(
  origins: readonly Origin[],
  rechecks: readonly Recheck[],
) {
  const decisions = latestById(rechecks);
  return origins.some(({ id }) => decisions.get(id)?.decision === "resolved");
}

function validateRechecks(
  packet: PreparedReview["packet"],
  rechecks: readonly Recheck[],
) {
  const threads = new Map(
    packet.threads.map((thread) => [thread.origin.id, thread]),
  );
  const covered = new Set<string>();
  for (const recheck of rechecks) {
    const thread = threads.get(recheck.id);
    if (!thread) return refuse("foreign-recheck");
    if (covered.has(recheck.id)) return refuse("duplicate-recheck");
    if (
      recheck.decision === "resolved" &&
      (!citesCurrentEvidence(packet.files, recheck) ||
        !supportsResolution(packet, thread, recheck))
    )
      return refuse("unverified-resolution");
    covered.add(recheck.id);
  }
  if (
    packet.threads.some(
      ({ origin }) => isMaterial(origin) && !covered.has(origin.id),
    )
  )
    return refuse("missing-recheck");
  return { kind: "validated" as const };
}

function validateHistory(rounds: readonly ReviewRound[]) {
  let prior: Origin[] = [];
  const attemptIds = new Set<string>();
  const checkedRounds: ReviewRound[] = [];
  for (const round of rounds) {
    const phase = round.phase;
    const previous = checkedRounds.at(-1);
    const reviewer = round.attempts.at(-1);
    const author = round.attempts.length === 2 ? round.attempts[0] : undefined;
    if (!boundedRound(round)) return refuse("history-bound-exceeded");
    if (
      round.round !== checkedRounds.length + 1 ||
      round.parentRef !== (previous?.candidateRef ?? null) ||
      phase !== round.scope.artifact ||
      (previous && !sameScope(previous.scope, round.scope)) ||
      !sha256Digest.test(round.sourceDigest) ||
      !reviewer ||
      reviewer.role !== (phase === "plan" ? "planReviewer" : "codeReviewer") ||
      round.attempts.length > 2 ||
      (author &&
        author.role !== (phase === "plan" ? "planner" : "corrector")) ||
      (!author &&
        (round.responses.length || round.authorSummary !== undefined)) ||
      (author && round.round === 1) ||
      (phase === "code" && !round.check) ||
      (round.check && round.check.candidateRef !== round.candidateRef) ||
      !parseReview({
        candidateRef: round.candidateRef,
        attempt: reviewer,
        findings: round.findings.map(({ finding }) => finding),
        rechecks: round.rechecks,
        risks: round.risks,
      }).success ||
      (author &&
        !parseAuthor({
          candidateRef: round.candidateRef,
          attempt: author,
          responses: round.responses,
          ...(round.authorSummary === undefined
            ? {}
            : { summary: round.authorSummary }),
        }).success)
    )
      return refuse("invalid-history");
    for (const { id } of round.attempts) {
      if (attemptIds.has(id)) return refuse("invalid-history");
      attemptIds.add(id);
    }
    const priorIds = new Set(prior.map(({ id }) => id));
    const checked = new Set(round.rechecks.map(({ id }) => id));
    const responded = new Set(round.responses.map(({ id }) => id));
    if (
      checked.size !== round.rechecks.length ||
      responded.size !== round.responses.length ||
      [...checked, ...responded].some((id) => !priorIds.has(id)) ||
      prior.some((origin) => isMaterial(origin) && !checked.has(origin.id))
    )
      return refuse("invalid-history");
    const rebuilt = assignFindings(
      round,
      prior,
      round.findings.map(({ finding }) => finding),
    );
    if (rebuilt.kind === "refused") return rebuilt;
    const threads = new Map(
      reviewThreads(checkedRounds, round.responses).map((thread) => [
        thread.origin.id,
        thread,
      ]),
    );
    const unsupported = round.rechecks.some((recheck) => {
      if (recheck.decision !== "resolved") return false;
      const thread = threads.get(recheck.id);
      return !thread || !supportsResolution(round, thread, recheck);
    });
    if (
      unsupported ||
      contradictsResolution(rebuilt.origins, round.rechecks) ||
      rebuilt.origins.some(({ id, reportId, ordinal }, index) => {
        const saved = round.findings[index];
        return (
          !saved ||
          saved.id !== id ||
          saved.reportId !== reportId ||
          saved.ordinal !== ordinal ||
          saved.round !== round.round
        );
      })
    )
      return refuse("invalid-history");
    prior = [...prior, ...rebuilt.origins];
    checkedRounds.push(round);
  }
  return indexAliases(prior);
}

export function validateRecordedHistory(rounds: readonly ReviewRound[]) {
  const validated = validateHistory(rounds);
  return validated.kind === "refused"
    ? validated
    : Object.freeze({ kind: "validated" as const });
}

export function recordReview(prepared: PreparedReview, observation: unknown) {
  const parsed = parseReview(observation);
  if (!parsed.success) return refuse("invalid-review-observation");
  if (containsHistoryCredential(parsed.data)) return refuse("unsafe-evidence");
  if (!boundedEvidence(parsed.data)) return refuse("history-bound-exceeded");
  const { packet, author, previousAttemptIds, earlierOrigins } = prepared;
  const {
    attempt,
    findings,
    rechecks: suppliedRechecks,
    risks = [],
  } = parsed.data;
  if (parsed.data.candidateRef !== packet.candidateRef)
    return refuse("review-candidate-mismatch");
  const expectedRole =
    packet.scope.artifact === "plan" ? "planReviewer" : "codeReviewer";
  if (
    attempt.role !== expectedRole ||
    attempt.id === author?.attempt.id ||
    previousAttemptIds.includes(attempt.id)
  )
    return refuse("review-attempt-not-independent");

  const indexed = indexAliases(earlierOrigins);
  if (indexed.kind === "refused") return indexed;
  const rechecks = suppliedRechecks.map((recheck) => {
    const id = indexed.aliases.get(recheck.id)?.id ?? recheck.id;
    return {
      ...recheck,
      id,
      ...(id === recheck.id ? {} : { sourceId: recheck.id }),
    };
  });
  const coverage = validateRechecks(packet, rechecks);
  if (coverage.kind === "refused") return coverage;
  const assigned = assignFindings(packet, earlierOrigins, findings);
  if (assigned.kind === "refused") return assigned;
  const decisions = latestById(rechecks);
  if (contradictsResolution(assigned.origins, rechecks))
    return refuse("conflicting-finding-alias");
  const unique = new Map<string, Origin>();
  for (const origin of [
    ...packet.threads.map(({ origin }) => origin),
    ...assigned.origins,
  ])
    if (!unique.has(origin.id)) unique.set(origin.id, origin);
  const blocking = [...unique.values()].filter(
    (origin) =>
      isMaterial(origin) && decisions.get(origin.id)?.decision !== "resolved",
  );
  const round: ReviewRound = {
    phase: packet.scope.artifact,
    scope: packet.scope,
    round: packet.round,
    candidateRef: packet.candidateRef,
    parentRef: packet.parentRef,
    findings: assigned.origins,
    sourceDigest: packet.sourceDigest,
    responses: author?.responses ?? [],
    rechecks,
    risks,
    check: packet.check,
    attempts: [...(author ? [author.attempt] : []), attempt],
    ...(author?.summary === undefined ? {} : { authorSummary: author.summary }),
  };
  if (!boundedRound(round)) return refuse("history-bound-exceeded");
  return freeze({ kind: "recorded" as const, round, blocking });
}

export function projectPolicyRound(round: ReviewRound) {
  return freeze({
    version: 1 as const,
    phase: round.phase,
    round: round.round,
    candidateRef: round.candidateRef,
    findings: round.findings.map(({ id, reportId, finding }) => ({
      ...finding,
      id: finding.id ?? id,
      historyId: id,
      reportId,
      severity: finding.severity ?? null,
      kind: finding.kind ?? null,
      milestone: finding.milestone ?? null,
      rule: finding.rule ?? null,
      trigger: finding.trigger ?? null,
      impact: finding.impact ?? null,
      evidence: finding.evidence ?? null,
      verification: finding.verification ?? null,
    })),
    responses: round.responses.map((response) => ({ ...response })),
    rechecks: structuredClone(round.rechecks),
    check: round.check ? { ...round.check } : null,
    attempts: Object.fromEntries(
      round.attempts.map(
        ({ id, role, status, usageKnown, requested, observed, utc }) => [
          id,
          {
            role,
            status: status ?? null,
            usageKnown,
            requested: requested ? { ...requested } : null,
            observed: observed ? { ...observed } : null,
            utc: utc ?? null,
          },
        ],
      ),
    ),
  });
}
