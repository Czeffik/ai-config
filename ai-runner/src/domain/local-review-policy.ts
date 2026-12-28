import { z } from "zod";
import {
  containsCredential,
  type DeepReadonly,
  freeze,
} from "./contract-values.js";
import {
  contentRefs,
  evidenceRef,
  type ReviewAttempt,
  type ReviewSubject,
} from "./local-review-history.js";

// Refinements remain local because the provider schema cannot express them.
export const reviewText = z.string().refine((value) => value.trim().length > 0);
const id = reviewText.refine((value) => /^[\w][\w.-]{0,80}$/.test(value));
const priority = z.enum(["must-fix", "should-fix", "nice-to-have", "nitpick"]);
const finding = z.strictObject({
  id,
  duplicateKey: id,
  location: reviewText,
  rule: reviewText,
  trigger: reviewText,
  consequence: reviewText,
  evidence: reviewText.nullable(),
  issue: reviewText,
  fix: reviewText,
  verification: reviewText,
  kind: z.enum(["observed-failure", "credible-risk", "question"]),
  severity: z.enum(["critical", "major", "minor"]),
  priority,
  basis: z.enum([
    "requirement",
    "check",
    "integrity",
    "bounded-harm",
    "portability",
    "optional-value",
    "cosmetic",
    "unknown",
  ]),
  support: z
    .strictObject({ environment: reviewText, gap: reviewText })
    .nullable(),
  milestone: z.enum(["plan", "inspection", "release"]),
  milestoneReason: reviewText,
});
const citedAnswer = {
  id,
  evidence: reviewText,
  verification: reviewText,
};
export const localResponse = z.union([
  z.strictObject({ ...citedAnswer, decision: z.literal("fixed") }),
  z.strictObject({ ...citedAnswer, decision: z.literal("declined") }),
  z.strictObject({
    id,
    decision: z.literal("deferred"),
    risk: reviewText,
    trigger: reviewText,
  }),
  z.strictObject({
    id,
    decision: z.literal("decision-requested"),
    question: reviewText,
    impact: reviewText,
  }),
]);
const recheck = z.strictObject({
  id,
  decision: z.enum(["resolved", "open", "regressed", "disputed"]),
  evidence: reviewText,
  verification: reviewText,
});
const confirmation = z.strictObject({
  id,
  authorAttemptId: id,
  criterionId: id,
  evidence: reviewText,
});
export const localReview = z.strictObject({
  findings: z.array(finding),
  risks: z.array(reviewText),
  rechecks: z.array(recheck),
  confirmations: z.array(confirmation),
});
const advisoryCriterion = z.strictObject({
  id,
  priority: z.enum(["nice-to-have", "nitpick"]),
  duplicateKey: id.nullable(),
  decision: z.literal("deferred"),
  location: reviewText.nullable(),
  evidence: reviewText,
  evidencePaths: z.array(reviewText),
  risk: reviewText,
  trigger: reviewText,
});
const contraryCriterion = z.strictObject({
  id,
  priority,
  duplicateKey: id,
  decision: z.literal("declined"),
  location: reviewText,
  evidence: reviewText,
  evidencePaths: z.array(reviewText),
  verification: reviewText,
});
export const localCriteria = z.array(
  z.union([advisoryCriterion, contraryCriterion]),
);

export type Review = DeepReadonly<z.infer<typeof localReview>>;
export type Response = DeepReadonly<z.infer<typeof localResponse>>;
export type Criteria = DeepReadonly<z.infer<typeof localCriteria>>;
type Finding = Review["findings"][number];
type Recheck = Review["rechecks"][number];
type Criterion = Criteria[number];
export type Author = DeepReadonly<{
  attempt: ReviewAttempt;
  taskId: string;
  outputRef: string;
  planRef: string | null;
  written: readonly string[];
  responses: readonly Response[];
  criteria: readonly {
    criterion: Criterion;
    evidenceRefs: Record<string, string>;
  }[];
}>;
export type AttributedResponse = DeepReadonly<{
  author: ReviewAttempt | "operator";
  candidateRef: string | null;
  response: Response;
  criterion?: {
    value: Criterion;
    taskId: string;
    outputRef: string;
    evidenceRefs: Record<string, string>;
    independentEvidence: string;
  };
}>;
export type Comment = DeepReadonly<{
  id: string;
  duplicateKey: string;
  aliases: string[];
  reports: { finding: Finding; subject: ReviewSubject }[];
  priority: Finding["priority"];
  material: boolean;
  milestone: Finding["milestone"];
  status: "open" | "resolved" | "deferred" | "decision";
  pending: string | null;
  awaitingAuthorResponse: boolean;
  responses: AttributedResponse[];
  rechecks: { result: Recheck; subject: ReviewSubject }[];
}>;
export type ReviewRound = DeepReadonly<{
  subject: ReviewSubject;
  review: Review;
  comments: Comment[];
}>;
export const exclusionSchema = z.strictObject({
  duplicateKey: id,
  rule: reviewText,
  reason: reviewText,
});
const approvalSchema = z.strictObject({
  choice: z.enum(["ordinary", "demonstration"]),
  planRef: reviewText,
  baselineRef: reviewText,
  exclusions: z.array(exclusionSchema),
  responses: z.array(localResponse),
});
export type ReleaseExclusion = DeepReadonly<z.infer<typeof exclusionSchema>>;
export type ApprovalChoice = DeepReadonly<z.infer<typeof approvalSchema>>;
export type ApprovalPresentation = DeepReadonly<{
  planRef: string;
  baselineRef: string;
  releaseOnly: ReleaseExclusion[];
  demonstration: string | null;
  optionalComments: Comment[];
}>;
type Files = Readonly<Record<string, string>>;

const reviewDefinitions = `Priorities are must-fix for demonstrated mandatory failures or credible material risks, should-fix for concrete value with bounded harm, nice-to-have for optional value, and nitpick for cosmetics. State an observed failure, credible risk, or question and its severity independently. Use a stable ID and duplicateKey, and cite the governing rule, trigger, consequence, evidence, minimal fix, verification and affected milestone with reason. Use evidence null for a question with missing evidence. A portability gap names the supported environment and missing coverage.`;
export const reviewPolicyInstructions = `${reviewDefinitions} Include every material prior ID with a fresh recheck and evidence, including regressions. For an open obligation with partial improvement, quote the new relevant plan criterion, test or changed source line exactly in verification and explain what remains in evidence. Use the repository-relative file path for location when the evidence comes from a selected file. Use the runner's exact supplied subject. Confirm only applicable standing criteria whose cited evidence matches the candidate. Keep applicable prior risks visible. Mark changed requirements, unresolved rules and material disputes for the owner.`;
export const authorPolicyInstructions = `${reviewDefinitions} Give standing criteria for both nice-to-have and nitpick suggestions, with explicit deferral risk and trigger. A contrary criterion is allowed for a known claim with matching obligation key, location, evidence and verification. Cite exact evidence paths from the supplied data. Use the canonical IDs to respond to all supplied outstanding comments: fixed with evidence and verification, declined with contrary evidence and verification, deferred with risk and trigger, or decision-requested with question and impact. Initial authors return no responses when no comments have been supplied.`;

function classification(
  report: Finding,
  subject: ReviewSubject,
  mandatoryRules: readonly string[],
) {
  if (
    (subject.phase === "code" && report.milestone === "plan") ||
    (report.support &&
      report.basis !== "portability" &&
      report.basis !== "requirement") ||
    (report.basis === "check" &&
      report.kind === "observed-failure" &&
      subject.check?.passed !== false)
  )
    return null;
  const mandatory =
    mandatoryRules.includes(report.rule) ||
    report.basis === "requirement" ||
    report.basis === "check" ||
    report.basis === "integrity" ||
    report.severity === "critical";
  const disputed = report.priority === "must-fix" && report.basis === "unknown";
  if (!report.evidence || report.kind === "question" || disputed)
    return {
      priority: mandatory || disputed ? "must-fix" : "nice-to-have",
      material: mandatory || disputed,
      question: true,
    } as const;
  if (mandatory)
    return { priority: "must-fix", material: true, question: false } as const;
  if (
    report.basis === "bounded-harm" ||
    (report.basis === "portability" && report.support)
  )
    return {
      priority: "should-fix",
      material: false,
      question: false,
    } as const;
  return {
    priority: report.basis === "cosmetic" ? "nitpick" : "nice-to-have",
    material: false,
    question: false,
  } as const;
}

function pendingComment(
  report: Finding,
  subject: ReviewSubject,
  decision: NonNullable<ReturnType<typeof classification>>,
): Comment {
  return {
    id: report.id,
    duplicateKey: report.duplicateKey,
    aliases: [report.id],
    reports: [{ finding: report, subject }],
    priority: decision.priority,
    material: decision.material,
    milestone: report.milestone,
    status: decision.question && decision.material ? "decision" : "open",
    pending: decision.question
      ? "Evidence is missing or the rule needs clarification."
      : "Awaiting an author response.",
    awaitingAuthorResponse: true,
    responses: [],
    rechecks: [],
  };
}

function mergeFinding(
  comments: Map<string, Comment>,
  report: Finding,
  subject: ReviewSubject,
  mandatoryRules: readonly string[],
) {
  const decision = classification(report, subject, mandatoryRules);
  if (!decision) return false;
  const alias = [...comments.values()].find((item) =>
    item.aliases.includes(report.id),
  );
  const original = comments.get(report.duplicateKey);
  const current = pendingComment(report, subject, decision);
  if (
    alias &&
    (alias !== original ||
      alias.reports.some(
        ({ finding }) =>
          finding.id === report.id && finding.location !== report.location,
      ))
  )
    return false;
  if (!original) {
    comments.set(report.duplicateKey, current);
    return true;
  }
  const previous = original.reports.at(-1)!;
  if (
    previous.finding.rule !== report.rule ||
    previous.finding.basis !== report.basis ||
    original.milestone !== report.milestone ||
    original.priority !== current.priority ||
    (previous.subject.round === subject.round &&
      previous.finding.kind !== report.kind)
  )
    return false;
  const changedEvidence =
    previous.finding.evidence !== report.evidence ||
    previous.finding.kind !== report.kind ||
    previous.finding.support?.environment !== report.support?.environment ||
    previous.finding.support?.gap !== report.support?.gap;
  const keepDisposition =
    !changedEvidence &&
    (original.status === "deferred" ||
      (original.status === "resolved" &&
        (!original.material ||
          previous.subject.candidateRef === subject.candidateRef)));
  comments.set(report.duplicateKey, {
    ...original,
    status: keepDisposition ? original.status : current.status,
    pending:
      keepDisposition || (!changedEvidence && original.status === "open")
        ? original.pending
        : current.pending,
    awaitingAuthorResponse: original.awaitingAuthorResponse || changedEvidence,
    aliases: [...new Set([...original.aliases, report.id])],
    reports: [...original.reports, ...current.reports],
  });
  return true;
}

export function outstanding(comments: readonly Comment[]) {
  return comments.filter(
    ({ status }) => status === "open" || status === "decision",
  );
}

export function exactResponses(
  comments: readonly Comment[],
  responses: readonly Response[],
) {
  const ids = new Set(comments.map(({ id }) => id));
  return (
    responses.length === ids.size &&
    responses.every((response) => ids.delete(response.id))
  );
}

export async function bindAuthor(
  output: Readonly<{ criteria: Criteria; responses: readonly Response[] }>,
  attempt: ReviewAttempt,
  taskId: string,
  planRef: string | null,
  files: Files,
  permitted: readonly string[],
  written: readonly string[],
): Promise<Author | null> {
  const { criteria, responses } = output;
  const seen = new Set<string>();
  if (
    !criteria.some(
      ({ priority, decision }) =>
        priority === "nice-to-have" && decision === "deferred",
    ) ||
    !criteria.some(
      ({ priority, decision }) =>
        priority === "nitpick" && decision === "deferred",
    )
  )
    return null;
  for (const criterion of criteria) {
    if (
      seen.has(criterion.id) ||
      new Set(criterion.evidencePaths).size !==
        criterion.evidencePaths.length ||
      criterion.evidencePaths.some(
        (path) => !permitted.includes(path) || !Object.hasOwn(files, path),
      ) ||
      (!planRef &&
        criterion.decision === "declined" &&
        !criterion.evidencePaths.length)
    )
      return null;
    seen.add(criterion.id);
  }
  return freeze({
    attempt,
    taskId,
    outputRef: await evidenceRef("author-output", output),
    planRef,
    written: [...written],
    responses,
    criteria: await Promise.all(
      criteria.map(async (criterion) => ({
        criterion,
        evidenceRefs: await contentRefs(files, criterion.evidencePaths),
      })),
    ),
  });
}

function matchingCriteria(
  comment: Comment,
  authors: readonly Author[],
  subject: ReviewSubject,
  currentEvidence: Readonly<Record<string, string>>,
) {
  const report = comment.reports.at(-1)!.finding;
  const locations = new Set(
    comment.reports.map(({ finding }) => finding.location),
  );
  const latestWriters = [...locations].map((path) =>
    [...authors].reverse().find((author) => author.written.includes(path)),
  );
  return authors.flatMap((author, index) => {
    if (
      subject.phase === "plan"
        ? author.planRef !== subject.candidateRef
        : latestWriters.some((writer) => writer !== author)
    )
      return [];
    return author.criteria
      .filter(
        ({ criterion, evidenceRefs }) =>
          criterion.priority === comment.priority &&
          (criterion.duplicateKey === null ||
            criterion.duplicateKey === comment.duplicateKey) &&
          (criterion.location === null ||
            (locations.size === 1 && criterion.location === report.location)) &&
          (criterion.decision !== "declined" ||
            subject.phase === "plan" ||
            criterion.evidencePaths.includes(report.location)) &&
          Object.entries(evidenceRefs).every(
            ([path, ref]) =>
              currentEvidence[path] === ref &&
              !authors
                .slice(index + 1)
                .some((later) => later.written.includes(path)),
          ),
      )
      .map((match) => ({ ...match, author }));
  });
}

export function recordResponses(
  comments: readonly Comment[],
  responses: readonly AttributedResponse[],
  changed: boolean,
  exclusions: readonly ReleaseExclusion[] = [],
): readonly Comment[] {
  return freeze(
    comments.map((comment) => {
      const answer = responses.find(
        ({ response }) => response.id === comment.id,
      );
      if (!answer) return comment;
      const { response } = answer;
      let status: Comment["status"] = "open";
      let pending: string | null =
        "Awaiting independent evidence on the reviewed candidate.";
      if (requestsOwnerChoice(comment, response, exclusions)) {
        status = "decision";
        pending =
          response.decision === "decision-requested"
            ? response.question
            : response.decision === "deferred"
              ? response.risk
              : pending;
      } else if (response.decision === "deferred") {
        status = comment.material ? "open" : "deferred";
        pending = comment.material ? response.risk : null;
      } else if (response.decision === "declined" && !comment.material) {
        status = "resolved";
        pending = null;
      } else if (response.decision === "fixed" && !changed) {
        pending = "No change was supplied to support the claimed fix.";
      }
      const last = comment.responses.at(-1);
      const replacesPrepared =
        last && last.candidateRef === null && last.author === answer.author;
      const previousResponses = replacesPrepared
        ? comment.responses.slice(0, -1)
        : comment.responses;
      return {
        ...comment,
        status,
        pending,
        awaitingAuthorResponse: false,
        responses: [...previousResponses, answer],
      };
    }),
  );
}

function confirmedResponses(
  review: Review,
  comments: ReadonlyMap<string, Comment>,
  authors: readonly Author[],
  subject: ReviewSubject,
  currentEvidence: Readonly<Record<string, string>>,
) {
  const replies: AttributedResponse[] = [];
  const seen = new Set<string>();
  for (const confirmation of review.confirmations) {
    const comment = [...comments.values()].find(
      ({ id }) => id === confirmation.id,
    );
    if (
      !comment ||
      seen.has(comment.id) ||
      comment.status !== "open" ||
      !comment.reports.some(
        ({ subject: origin }) => origin.round === subject.round,
      )
    )
      return null;
    const matches = matchingCriteria(
      comment,
      authors,
      subject,
      currentEvidence,
    );
    if (matches.length !== 1) return null;
    const { criterion, author, evidenceRefs } = matches[0]!;
    if (
      author.attempt.attemptId !== confirmation.authorAttemptId ||
      criterion.id !== confirmation.criterionId
    )
      return null;
    seen.add(comment.id);
    const response: Response =
      criterion.decision === "declined"
        ? {
            id: comment.id,
            decision: "declined",
            evidence: criterion.evidence,
            verification: criterion.verification,
          }
        : {
            id: comment.id,
            decision: "deferred",
            risk: criterion.risk,
            trigger: criterion.trigger,
          };
    replies.push({
      author: author.attempt,
      candidateRef: subject.candidateRef,
      response,
      criterion: {
        value: criterion,
        taskId: author.taskId,
        outputRef: author.outputRef,
        evidenceRefs,
        independentEvidence: confirmation.evidence,
      },
    });
  }
  return replies;
}

function recheckComments(
  review: Review,
  comments: readonly Comment[],
  prior: readonly Comment[],
  subject: ReviewSubject,
  invalidated: ReadonlySet<string>,
) {
  const byId = new Map(comments.map((comment) => [comment.id, comment]));
  const priorById = new Map(prior.map((comment) => [comment.id, comment]));
  const seen = new Set<string>();
  for (const result of review.rechecks) {
    const comment = byId.get(result.id);
    const previous = priorById.get(result.id);
    const answer = comment?.responses.at(-1);
    const latestReport = comment?.reports.at(-1);
    const reported = latestReport?.subject.round === subject.round;
    const boundAnswer = answer?.candidateRef === subject.candidateRef;
    const confirmedClosure =
      previous?.status === "resolved" &&
      !reported &&
      !invalidated.has(result.id);
    if (
      !comment ||
      seen.has(result.id) ||
      (!previous && !answer?.criterion) ||
      (result.decision === "regressed" && previous?.status !== "resolved") ||
      (result.decision === "resolved" &&
        ((!confirmedClosure &&
          (!boundAnswer ||
            !(
              answer.response.decision === "declined" ||
              answer.response.decision === "fixed"
            ))) ||
          (reported && !answer?.criterion) ||
          comment.status === "decision"))
    )
      return null;
    seen.add(result.id);
    const status =
      result.decision === "resolved"
        ? "resolved"
        : result.decision === "disputed"
          ? "decision"
          : "open";
    byId.set(comment.id, {
      ...comment,
      status,
      pending: status === "resolved" ? null : result.evidence,
      awaitingAuthorResponse:
        status !== "resolved" &&
        (result.decision === "regressed" || comment.awaitingAuthorResponse),
      rechecks: [...comment.rechecks, { result, subject }],
    });
  }
  return [...byId.values()];
}

function validHistory(
  history: readonly ReviewRound[],
  prior: readonly Comment[],
  subject: ReviewSubject,
  responseAuthor: Author | null,
  exclusions: readonly ReleaseExclusion[],
) {
  const expectedRole =
    subject.phase === "plan" ? "planReviewer" : "codeReviewer";
  const attemptIds = new Set<string>();
  for (const [index, round] of [...history, { subject }].entries()) {
    const recorded = round.subject;
    if (
      recorded.phase !== subject.phase ||
      recorded.baselineRef !== subject.baselineRef ||
      recorded.round !== index + 1 ||
      recorded.attempt.role !== expectedRole ||
      recorded.attempt.status !== "completed" ||
      (recorded.check === null) !== (recorded.phase === "plan") ||
      attemptIds.has(recorded.attempt.attemptId)
    )
      return false;
    attemptIds.add(recorded.attempt.attemptId);
  }
  const last = history.at(-1);
  const saved = last?.comments ?? [];
  if (!responseAuthor) return JSON.stringify(prior) === JSON.stringify(saved);
  const planner = subject.phase === "plan";
  const expectedTask = planner
    ? `plan-${subject.round}`
    : `correction-${subject.round - 1}`;
  const expectedAuthor = planner ? "planner" : "corrector";
  const changed = last?.subject.candidateRef !== subject.candidateRef;
  const wroteFiles = responseAuthor.written.length > 0;
  if (
    !last ||
    responseAuthor.attempt.role !== expectedAuthor ||
    responseAuthor.attempt.status !== "completed" ||
    responseAuthor.taskId !== expectedTask ||
    responseAuthor.attempt.attemptId !== `${expectedAuthor}.${expectedTask}` ||
    attemptIds.has(responseAuthor.attempt.attemptId) ||
    responseAuthor.planRef !== (planner ? subject.candidateRef : null) ||
    (!planner && changed !== wroteFiles) ||
    !exactResponses(outstanding(saved), responseAuthor.responses) ||
    (!changed &&
      responseAuthor.responses.some(({ decision }) => decision === "fixed"))
  )
    return false;
  const expected = recordResponses(
    saved,
    authorResponses(
      responseAuthor,
      responseAuthor.responses,
      subject.candidateRef,
    ),
    changed,
    exclusions,
  );
  return JSON.stringify(prior) === JSON.stringify(expected);
}

export function assessReview({
  prior,
  history,
  subject,
  review,
  authors,
  currentEvidence,
  mandatoryRules,
  responseAttemptId = null,
  exclusions = [],
}: Readonly<{
  prior: readonly Comment[];
  history: readonly ReviewRound[];
  subject: ReviewSubject;
  review: Review;
  mandatoryRules: readonly string[];
  authors: readonly Author[];
  currentEvidence: Readonly<Record<string, string>>;
  responseAttemptId?: string | null;
  exclusions?: readonly ReleaseExclusion[];
}>): ReviewRound | null {
  const last = history.at(-1);
  const responseAuthors = authors.filter(
    ({ attempt }) => attempt.attemptId === responseAttemptId,
  );
  if (
    (responseAttemptId !== null && responseAuthors.length !== 1) ||
    !validHistory(
      history,
      prior,
      subject,
      responseAuthors[0] ?? null,
      exclusions,
    ) ||
    authors.some(
      (author) => author.attempt.attemptId === subject.attempt.attemptId,
    )
  )
    return null;

  const changes = last?.subject.candidateRef !== subject.candidateRef;
  const invalidated = new Set<string>();
  const comments = new Map(
    prior.map((comment): [string, Comment] => {
      const response = comment.responses.at(-1);
      const criterion = response?.criterion;
      if (
        !changes ||
        !criterion ||
        !response ||
        response.author === "operator" ||
        (comment.status !== "resolved" && comment.status !== "deferred")
      )
        return [comment.duplicateKey, comment];
      const attemptId = response.author.attemptId;
      const matches = matchingCriteria(
        comment,
        authors,
        subject,
        currentEvidence,
      );
      if (
        matches.length === 1 &&
        matches.some(
          (match) =>
            match.author.attempt.attemptId === attemptId &&
            match.author.outputRef === criterion.outputRef &&
            match.criterion.id === criterion.value.id,
        )
      )
        return [comment.duplicateKey, comment];
      invalidated.add(comment.id);
      return [
        comment.duplicateKey,
        {
          ...comment,
          status: "open",
          awaitingAuthorResponse: true,
          pending:
            "The standing criterion no longer applies to the current candidate.",
        },
      ];
    }),
  );
  const seen = new Set<string>();
  for (const report of review.findings) {
    if (
      seen.has(report.id) ||
      !mergeFinding(comments, report, subject, mandatoryRules)
    )
      return null;
    seen.add(report.id);
  }
  const confirmations = confirmedResponses(
    review,
    comments,
    authors,
    subject,
    currentEvidence,
  );
  if (!confirmations) return null;
  const current = [...comments.values()].map((comment): Comment => {
    if (changes && comment.material && comment.status === "resolved")
      return {
        ...comment,
        status: "open",
        pending: "The changed candidate needs fresh independent evidence.",
      };
    return comment;
  });
  const responded = recordResponses(current, confirmations, changes);
  const rechecked = recheckComments(
    review,
    responded,
    prior,
    subject,
    invalidated,
  );
  return rechecked && freeze({ subject, review, comments: rechecked });
}

export type ReviewProgressFacts = DeepReadonly<{
  newBlockers: string[];
  unchanged: string[];
  regressions: string[];
  checkStalled: boolean;
  checkRegression: boolean;
}>;

export type ProgressEvidence = Readonly<{
  plan?: { before: readonly string[]; after: readonly string[] };
  files?: {
    before: Readonly<Record<string, string>>;
    after: Readonly<Record<string, string>>;
  };
}>;

function verifiedImprovement(
  comment: Comment,
  current: ReviewSubject,
  evidence: ProgressEvidence,
) {
  const recheck = comment.rechecks.at(-1);
  if (
    recheck?.subject.round !== current.round ||
    recheck.subject.candidateRef !== current.candidateRef ||
    recheck.result.decision !== "open"
  )
    return false;
  const observed = recheck.result.verification.trim();
  if (evidence.plan)
    return (
      evidence.plan.after.includes(observed) &&
      !evidence.plan.before.includes(observed)
    );
  if (!evidence.files) return false;
  // Match a complete observed line within a file already relevant to this obligation.
  return comment.reports.some(({ finding, subject }) => {
    if (subject.round >= current.round) return false;
    const { before, after } = evidence.files!;
    const lines = (content?: string) =>
      content?.split(/\r?\n/).map((line) => line.trim()) ?? [];
    return (
      lines(after[finding.location]).includes(observed) &&
      !lines(before[finding.location]).includes(observed)
    );
  });
}

type CheckedFiles = NonNullable<ProgressEvidence["files"]>["before"];
type JavaCheckDiagnostic = Readonly<{ id: string; assertion?: string }>;

function stableJavaAssertion(
  frame: RegExpMatchArray | null | undefined,
  files: CheckedFiles | undefined,
  otherFiles: CheckedFiles | undefined,
) {
  const { method, file, line } = frame?.groups ?? {};
  if (!method || !file || !line || !files || !otherFiles) return undefined;
  const packagePath = method
    .slice(method.lastIndexOf("/") + 1)
    .split(".")
    .slice(0, -2);
  const suffix = [...packagePath, file].join("/");
  const paths = Object.keys(files).filter(
    (path) => path === suffix || path.endsWith(`/${suffix}`),
  );
  if (paths.length !== 1) return undefined;
  const path = paths[0]!;
  const sourceLines = files[path]!.split(/\r?\n/u).map((text) => text.trim());
  const assertion = sourceLines[Number(line) - 1];
  if (!assertion || !/^assert(?:\s|\().*;$/u.test(assertion)) return undefined;
  const otherLines =
    otherFiles[path]?.split(/\r?\n/u).map((text) => text.trim()) ?? [];
  if (
    sourceLines.filter((text) => text === assertion).length !== 1 ||
    otherLines.filter((text) => text === assertion).length !== 1
  )
    return undefined;
  // Use the trace line to find the assertion text preserved in both files.
  return JSON.stringify([path, assertion]);
}

function javaCheckDiagnostics(
  output: string,
  files?: CheckedFiles,
  otherFiles?: CheckedFiles,
): JavaCheckDiagnostic[] {
  const lines = output.split(/\r?\n/);
  return lines.flatMap((line, index) => {
    const compiler = line.trim().match(/^(.+\.java):\d+:\s+error:\s+(.+)$/u);
    if (compiler) return [{ id: `${compiler[1]}: ${compiler[2]}` }];
    const thrown = line
      .trim()
      .match(
        /^(?:Exception in thread "[^"]+"\s+|Caused by:\s+)?((?:[\w$]+\.)*[\w$]*(?:Exception|Error))(?::\s*(.+))?$/u,
      );
    if (!thrown) return [];
    const frame = lines[index + 1]
      ?.trim()
      .match(
        /^at\s+(?<method>[^\s(]+)\((?:(?<file>[\w$]+\.java):(?<line>[1-9]\d*)|[^)]*)\)/u,
      );
    const id = `${thrown[1]}: ${frame?.groups?.method ?? thrown[2] ?? ""}`;
    const assertion = thrown[1]?.endsWith("AssertionError")
      ? stableJavaAssertion(frame, files, otherFiles)
      : undefined;
    return [assertion ? { id, assertion } : { id }];
  });
}

function changedCheckDiagnosis(
  before: string,
  after: string,
  files: ProgressEvidence["files"],
) {
  const previous = javaCheckDiagnostics(before, files?.before, files?.after);
  const current = javaCheckDiagnostics(after, files?.after, files?.before);
  return (
    previous.length > 0 &&
    current.length > 0 &&
    current.every(
      (diagnostic) =>
        !previous.some((earlier) =>
          earlier.assertion && diagnostic.assertion
            ? earlier.assertion === diagnostic.assertion
            : earlier.id === diagnostic.id,
        ),
    )
  );
}

export function reviewProgress(
  previous: ReviewRound | undefined,
  current: ReviewRound,
  exclusions: readonly ReleaseExclusion[],
  evidence: ProgressEvidence,
): ReviewProgressFacts {
  const newBlockers: string[] = [];
  const unchanged: string[] = [];
  const regressions: string[] = [];
  if (previous) {
    const prior = new Map(
      previous.comments.map((comment) => [comment.duplicateKey, comment]),
    );
    for (const comment of current.comments) {
      if (
        !comment.material ||
        comment.status === "resolved" ||
        releaseExclusion(comment, exclusions)
      )
        continue;
      const earlier = prior.get(comment.duplicateKey);
      if (!earlier?.material || releaseExclusion(earlier, exclusions))
        newBlockers.push(comment.id);
      else if (earlier.status === "resolved") regressions.push(comment.id);
      else if (!verifiedImprovement(comment, current.subject, evidence))
        unchanged.push(comment.id);
    }
  }
  const before = previous?.subject.check;
  const after = current.subject.check;
  return freeze({
    newBlockers,
    unchanged,
    regressions,
    checkRegression: before?.passed === true && after?.passed === false,
    checkStalled:
      before?.passed === false &&
      after?.passed === false &&
      !changedCheckDiagnosis(before.output, after.output, evidence.files),
  });
}

export function releaseExclusion(
  comment: Comment,
  exclusions: readonly ReleaseExclusion[],
) {
  return (
    comment.material &&
    comment.milestone === "release" &&
    comment.status === "open" &&
    comment.reports.every(
      ({ finding }) =>
        finding.basis === "requirement" && finding.severity !== "critical",
    ) &&
    exclusions.some(
      ({ duplicateKey, rule, reason }) =>
        duplicateKey === comment.duplicateKey &&
        comment.reports.every(
          ({ finding }) =>
            finding.rule === rule && finding.milestoneReason === reason,
        ),
    )
  );
}

export function requestsOwnerChoice(
  comment: Comment,
  response: Response,
  exclusions: readonly ReleaseExclusion[],
) {
  return (
    response.decision === "decision-requested" ||
    (comment.material &&
      response.decision === "deferred" &&
      !releaseExclusion(comment, exclusions))
  );
}

export function needsResponse(comment: Comment) {
  return (
    comment.status === "open" &&
    (comment.material ||
      (comment.priority === "should-fix" && comment.awaitingAuthorResponse))
  );
}

export function authorResponses(
  author: Author,
  responses: readonly Response[],
  candidateRef: string | null,
) {
  return responses.map((response) => ({
    response,
    author: author.attempt,
    candidateRef,
  }));
}

function validateApproval(selected: unknown) {
  if (containsCredential(selected)) return null;
  const parsed = approvalSchema.safeParse(selected);
  return parsed.success ? parsed.data : null;
}

export function decideLocalApproval(
  presentation: ApprovalPresentation,
  selected: boolean | ApprovalChoice,
  comments: readonly Comment[],
) {
  if (selected === false)
    return { stopped: "The reviewed plan was declined." } as const;
  const choice = selected === true ? null : validateApproval(selected);
  const { planRef, baselineRef, releaseOnly, optionalComments, demonstration } =
    presentation;
  if (
    selected !== true &&
    (!choice ||
      choice.planRef !== planRef ||
      choice.baselineRef !== baselineRef)
  )
    return {
      stopped: "The approval does not match the reviewed plan and baseline.",
    } as const;
  const responses = choice?.responses ?? [];
  const ids = new Set(optionalComments.map(({ id }) => id));
  if (
    responses.some(
      (response) => !ids.delete(response.id) || response.decision === "fixed",
    )
  )
    return {
      stopped: "The approval contains invalid optional review responses.",
    } as const;
  if (choice?.choice === "demonstration") {
    if (
      !demonstration ||
      !releaseOnly.length ||
      JSON.stringify(choice.exclusions) !== JSON.stringify(releaseOnly) ||
      releaseOnly.some(
        ({ duplicateKey }) =>
          !comments.some(
            (comment) =>
              comment.duplicateKey === duplicateKey &&
              releaseExclusion(comment, releaseOnly),
          ),
      )
    )
      return {
        stopped:
          "The demonstration selection does not match the reviewed release exclusions.",
      } as const;
    return freeze({ scope: demonstration, responses });
  }
  if (releaseOnly.length || choice?.exclusions.length)
    return {
      stopped:
        "Release requirements need a separate affirmative demonstration choice.",
    } as const;
  return freeze({ scope: null, responses });
}

export function reviewOutcomeFacts(
  planComments: readonly Comment[],
  codeComments: readonly Comment[],
  explicit: readonly ReleaseExclusion[],
) {
  const comments = [...planComments, ...codeComments];
  const release = comments.filter(({ milestone }) => milestone === "release");
  const risks = comments.flatMap(({ id, pending, responses }) => {
    const response = responses.at(-1)?.response;
    if (response?.decision === "deferred")
      return [`${id} · ${response.risk} · ${response.trigger}`];
    return pending ? [`${id} · ${pending}`] : [];
  });
  return {
    outstandingDecisions: comments.filter(
      ({ status }) => status === "decision",
    ),
    releaseRequirements: {
      status: release.some(
        ({ material, status }) => material && status !== "resolved",
      )
        ? "blocked"
        : explicit.length &&
            explicit.every(({ duplicateKey }) =>
              codeComments.some(
                (comment) =>
                  comment.duplicateKey === duplicateKey &&
                  comment.status === "resolved",
              ),
            )
          ? "satisfied-within-scope"
          : "unverified",
      explicit,
      comments: release,
    },
    risks,
  } as const;
}
