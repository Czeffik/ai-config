import { containsCredential, freeze } from "../../contract-values.js";
import {
  type AuthorObservation,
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
type CheckEvidence = Readonly<{
  candidateRef: string;
  passed: boolean;
  output: string;
}>;
type Change = Readonly<{
  path: string;
  before: string | null;
  after: string | null;
}>;
export type CandidateEvidence = Readonly<{
  scope: HistoryScope;
  ref: string;
  parentRef: string | null;
  files: Readonly<Record<string, string>>;
  delta: readonly Change[];
  check: CheckEvidence | null;
}>;
type Origin = Readonly<{
  id: string;
  reportId: string;
  round: number;
  ordinal: number;
  finding: ReviewObservation["findings"][number];
}>;
export type ReviewRound = Readonly<{
  phase: HistoryScope["artifact"];
  scope: HistoryScope;
  round: number;
  candidateRef: string;
  parentRef: string | null;
  findings: readonly Origin[];
  responses: readonly Response[];
  rechecks: readonly Recheck[];
  risks: readonly string[];
  check: CheckEvidence | null;
  attempts: readonly ReviewObservation["attempt"][];
}>;
type Thread = Readonly<{
  origin: Origin;
  response: Response | null;
  previousResponse: Response | null;
  previousRecheck: Recheck | null;
}>;
type PrepareInput = Readonly<{
  scope: HistoryScope;
  rounds: readonly ReviewRound[];
  candidate: CandidateEvidence;
  author?: AuthorObservation;
}>;

type RefusalReason =
  | "candidate-scope-mismatch"
  | "invalid-ancestry"
  | "check-candidate-mismatch"
  | "invalid-delta"
  | "unsafe-evidence"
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

function sameScope(left: HistoryScope, right: HistoryScope) {
  return (
    left.runId === right.runId &&
    left.milestone === right.milestone &&
    left.artifact === right.artifact &&
    left.requirement === right.requirement &&
    left.criteria.length === right.criteria.length &&
    left.criteria.every(
      (criterion, index) => criterion === right.criteria[index],
    )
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
      ({ path, before, after }) =>
        before === after ||
        after !==
          (Object.hasOwn(candidate.files, path) ? candidate.files[path] : null),
    )
  )
    return refuse("invalid-delta");
  if (containsCredential({ scope, rounds, candidate }))
    return refuse("unsafe-evidence");
  return { kind: "validated" as const };
}

function prepareAuthor(
  author: AuthorObservation | undefined,
  candidate: CandidateEvidence,
  rounds: readonly ReviewRound[],
  priorIds: ReadonlySet<string>,
) {
  if (!author) return { kind: "validated" as const, author: null };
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
  if (containsCredential(parsed.data)) return refuse("unsafe-evidence");

  const ids = new Set<string>();
  for (const response of parsed.data.responses) {
    if (!priorIds.has(response.id)) return refuse("foreign-response");
    if (ids.has(response.id)) return refuse("duplicate-response");
    ids.add(response.id);
  }
  return { kind: "validated" as const, author: parsed.data };
}

function latestById<T extends { readonly id: string }>(entries: readonly T[]) {
  return new Map(entries.map((entry) => [entry.id, entry]));
}

export function prepareReview(input: PrepareInput) {
  const validated = validateCandidate(input);
  if (validated.kind === "refused") return validated;
  const { scope, candidate, rounds } = input;
  const origins = rounds.flatMap(({ findings }) => findings);
  const priorIds = new Set(origins.map(({ id }) => id));
  const reply = prepareAuthor(input.author, candidate, rounds, priorIds);
  if (reply.kind === "refused") return reply;

  const responses = latestById(reply.author?.responses ?? []);
  const previousResponses = latestById(
    rounds.flatMap(({ responses }) => responses),
  );
  const previousRechecks = latestById(
    rounds.flatMap(({ rechecks }) => rechecks),
  );
  const threads: Thread[] = origins.map((origin) => ({
    origin,
    response: responses.get(origin.id) ?? null,
    previousResponse: previousResponses.get(origin.id) ?? null,
    previousRecheck: previousRechecks.get(origin.id) ?? null,
  }));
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
        check: candidate.check,
        threads,
      },
      author: reply.author,
      previousAttemptIds: rounds.flatMap(({ attempts }) =>
        attempts.map(({ id }) => id),
      ),
    }),
  );
}
type PreparedReview = Extract<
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

function supportsContest(
  response: Response,
  evidence: NonNullable<Recheck["evidence"]>,
  reason: string,
  content: string,
) {
  const { path, excerpt } = evidence;
  const lines = excerpt.replaceAll("\r\n", "\n");
  const quote = lines.trim();
  const citation = response.evidence.replaceAll("\r\n", "\n");
  if (!citesPath(citation, path) || !citation.includes(quote)) return false;

  const candidate = content.replaceAll("\r\n", "\n");
  return (
    `\n${candidate}\n`.includes(`\n${lines}\n`) &&
    reason.replaceAll("\r\n", "\n").trim() !== quote
  );
}

function supportsResolution(
  packet: PreparedReview["packet"],
  thread: Thread,
  recheck: Recheck,
) {
  const evidence = recheck.evidence;
  if (!evidence || !Object.hasOwn(packet.files, evidence.path)) return false;
  const content = packet.files[evidence.path];
  if (content === undefined) return false;

  const response = thread.response ?? thread.previousResponse;
  if (response?.decision === "declined" && response.disputed)
    return supportsContest(response, evidence, recheck.reason, content);
  if (!content.includes(evidence.excerpt)) return false;
  if (
    isMaterial(thread.origin) &&
    thread.previousRecheck?.decision !== "resolved" &&
    packet.delta.length === 0
  )
    return false;
  return packet.scope.artifact === "plan" || packet.check?.passed === true;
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
      !supportsResolution(packet, thread, recheck)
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

function findingOrigin(
  { scope, round }: PreparedReview["packet"],
  finding: ReviewObservation["findings"][number],
  index: number,
): Origin {
  const ordinal = index + 1;
  const source = JSON.stringify([
    scope.runId,
    scope.milestone,
    scope.artifact,
    round,
    ordinal,
  ]);
  return {
    id: `finding:${source}`,
    reportId: `report:${source}`,
    round,
    ordinal,
    finding,
  };
}

export function recordReview(prepared: PreparedReview, observation: unknown) {
  const parsed = parseReview(observation);
  if (!parsed.success) return refuse("invalid-review-observation");
  if (containsCredential(parsed.data)) return refuse("unsafe-evidence");
  const { packet, author, previousAttemptIds } = prepared;
  const { attempt, findings, rechecks, risks = [] } = parsed.data;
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

  const coverage = validateRechecks(packet, rechecks);
  if (coverage.kind === "refused") return coverage;
  const origins = findings.map((finding, index) =>
    findingOrigin(packet, finding, index),
  );
  const decisions = latestById(rechecks);
  const blocking = [
    ...packet.threads
      .map(({ origin }) => origin)
      .filter(
        (origin) =>
          isMaterial(origin) &&
          decisions.get(origin.id)?.decision !== "resolved",
      ),
    ...origins.filter(isMaterial),
  ];
  const round: ReviewRound = {
    phase: packet.scope.artifact,
    scope: packet.scope,
    round: packet.round,
    candidateRef: packet.candidateRef,
    parentRef: packet.parentRef,
    findings: origins,
    responses: author?.responses ?? [],
    rechecks,
    risks,
    check: packet.check,
    attempts: [...(author ? [author.attempt] : []), attempt],
  };
  return freeze({ kind: "recorded" as const, round, blocking });
}
