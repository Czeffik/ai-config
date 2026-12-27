import { z } from "zod";
import {
  approvedProfile,
  freeze,
  relativePattern,
  type DeepReadonly,
} from "../contracts.js";
import { decimalScale, scaledInteger } from "../usage/decimal.js";
import { validateGraph } from "./decisions.js";
import {
  draftReviewProvenance,
  draftReviewReceipt,
  draftReviewReceiptMatches,
  draftReviewRequest,
  draftReviewResult,
  type DraftReviewReceipt,
  type DraftReviewRequest,
} from "./draft-review.js";

const id = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const time = z.iso.datetime().refine((value) => !/\.\d{4,}Z$/.test(value));
const head = z.string().regex(/^[a-f0-9]{40}$/);
const plan = z.strictObject({
  author: id,
  goal: id,
  constraints: z.array(id),
  acceptance: z.array(id).min(1),
  cards: z
    .array(
      z.strictObject({
        id,
        outcome: id,
        definesContract: z.boolean().optional(),
        editConflicts: z.array(id).optional(),
        dependsOn: z.array(id),
        allowedFiles: z.array(relativePattern).min(1),
      }),
    )
    .min(1),
});
const version = z.strictObject({
  ref: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  revision: z.number().int().positive(),
  repository: z.string().startsWith("/"),
  head,
  profile: approvedProfile,
  plan,
  savedAt: time,
  status: z.enum(["draft", "reviewed", "approved", "invalidated"]),
  review: z
    .strictObject({
      reviewer: id,
      at: time,
      receiptId: id,
      draftReceipt: draftReviewReceipt.optional(),
    })
    .nullable(),
  approval: z.strictObject({ operator: id, at: time, proofId: id }).nullable(),
  invalidation: z.strictObject({ reason: id, at: time }).nullable(),
});
const question = z.strictObject({
  id,
  generation: z.number().int().positive(),
  consequence: id,
  recommendation: id,
  askedAt: time,
  answer: z
    .strictObject({
      text: id,
      kind: z.enum(["clarification", "requirement-change"]),
      at: time,
    })
    .nullable(),
});
const state = z.strictObject({
  runId: id,
  repository: z.string().startsWith("/"),
  head,
  owner: id,
  revision: z.number().int().nonnegative(),
  history: z.array(version),
  questions: z.array(question),
});
type State = z.infer<typeof state>;
type PlanVersion = State["history"][number];
type JvmProfile = Extract<PlanVersion["profile"], { version: 2 }>;
export type PlanState = DeepReadonly<State>;

// Reject deeply nested, cyclic, or explicitly undefined input before recursive parsers.
function bounded(value: unknown): boolean {
  const pending: Array<{ value: unknown; depth: number; leaving: boolean }> = [
    { value, depth: 0, leaving: false },
  ];
  const visiting = new WeakSet<object>();
  while (pending.length) {
    const item = pending.pop()!;
    if (item.value === undefined || item.depth > 100) return false;
    if (item.value !== null && typeof item.value === "object") {
      if (item.leaving) {
        visiting.delete(item.value);
        continue;
      }
      if (visiting.has(item.value)) return false;
      visiting.add(item.value);
      pending.push({ ...item, leaving: true });
      for (const child of Object.values(item.value))
        pending.push({ value: child, depth: item.depth + 1, leaving: false });
    }
  }
  return true;
}
const rejected = () =>
  freeze({ kind: "rejected" as const, reason: "invalid-plan" as const });
type Digest = (canonical: string) => string;
const digest = z.custom<Digest>((value) => typeof value === "function");
const base = { state, operator: id, at: time, digest };
const selected = z.strictObject({ ...base, planRef: id });
const auth = z.strictObject({
  state,
  operator: id,
  digest,
  planRef: id,
  repository: z.string().startsWith("/"),
  head,
});

// v2 has its own JavaScript canonical encoding; it never reinterprets v1 references.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`,
      )
      .join(",")}}`;
  return JSON.stringify(value);
}
function canonicalDigest(digest: Digest, value: unknown): string {
  const hash = digest(canonical(value));
  return /^[a-f0-9]{64}$/.test(hash) ? `sha256:${hash}` : "invalid";
}

/** Use the saved v2 profile encoding when reserving and consuming a draft review. */
export function draftReviewDigests(profile: JvmProfile, digest: Digest) {
  return freeze({
    profileDigest: canonicalDigest(digest, profile),
    budgetPolicyDigest: canonicalDigest(digest, profile.runtime.billingPolicy),
  });
}

/** Hash the complete ordered question history from the same state used to reserve. */
export function draftReviewQuestionsDigest(
  questions: PlanState["questions"],
  digest: Digest,
): string {
  return canonicalDigest(digest, questions);
}

function reference(
  digest: Digest,
  runId: string,
  revision: number,
  repository: string,
  gitHead: string,
  profile: unknown,
  contents: unknown,
): string {
  return canonicalDigest(digest, {
    version: 2,
    runId,
    revision,
    repository,
    head: gitHead,
    profile,
    plan: contents,
  });
}

function requestMatchesPlan(
  request: DraftReviewRequest,
  s: State,
  v: PlanVersion,
  digest: Digest,
): boolean {
  if (v.profile.version !== 2) return false;
  const { runtime, policyVersion } = v.profile;
  const { profileDigest, budgetPolicyDigest } = draftReviewDigests(
    v.profile,
    digest,
  );
  return (
    request.runId === s.runId &&
    request.repository === v.repository &&
    request.baseline === v.head &&
    request.revision === v.revision &&
    request.ownerId === s.owner &&
    request.authorId === v.plan.author &&
    request.scope.planRef === v.ref &&
    request.scope.profileDigest === profileDigest &&
    request.budgetPolicyDigest === budgetPolicyDigest &&
    request.policyVersion === policyVersion &&
    request.accountId === runtime.billingPolicy.pricingSource.accountId &&
    request.packageDigest === runtime.packageDigest &&
    request.issuerId === runtime.issuerId &&
    ordered(v.savedAt, request.reservedAt)
  );
}

function reusedReviewIdentity(s: State, receipt: DraftReviewReceipt): boolean {
  const { provenance: candidate } = receipt;
  return s.history.slice(0, candidate.request.revision - 1).some((v) => {
    const previous = v.review?.draftReceipt;
    if (!previous) return false;
    const { provenance } = previous;
    return (
      previous.id === receipt.id ||
      provenance.threadId === candidate.threadId ||
      provenance.request.authorThreadId === candidate.threadId ||
      provenance.invocationId === candidate.invocationId ||
      provenance.ledgerEntryId === candidate.ledgerEntryId ||
      provenance.request.attemptId === candidate.request.attemptId ||
      provenance.request.reservationId === candidate.request.reservationId
    );
  });
}

function validReview(s: State, v: PlanVersion, digest: Digest): boolean {
  const { review } = v;
  if (!review) return true;
  if (review.reviewer === v.plan.author || !ordered(v.savedAt, review.at))
    return false;
  const receipt = review.draftReceipt;
  if (v.profile.version === 1) return receipt === undefined;
  return (
    receipt !== undefined &&
    receipt.id === review.receiptId &&
    receipt.provenance.request.reviewerId === review.reviewer &&
    ordered(receipt.provenance.recordedAt, review.at) &&
    requestMatchesPlan(receipt.provenance.request, s, v, digest) &&
    !reusedReviewIdentity(s, receipt)
  );
}

function validState(s: State, digest: Digest): boolean {
  if (
    s.questions.some(
      (q, i) =>
        q.generation !==
          s.questions.slice(0, i).filter((previous) => previous.id === q.id)
            .length +
            1 ||
        (q.answer !== null && !ordered(q.askedAt, q.answer.at)),
    ) ||
    s.questions.some(
      (q, i) =>
        q.answer === null &&
        s.questions.slice(i + 1).some((later) => later.id === q.id),
    )
  )
    return false;
  return (
    s.history.length === s.revision &&
    s.history.every(
      (v, index) =>
        v.revision === index + 1 &&
        (index === 0 ||
          s.history[index - 1]!.profile.version <= v.profile.version) &&
        v.repository === s.repository &&
        v.profile.identity.operator === s.owner &&
        validReview(s, v, digest) &&
        (!v.approval ||
          (!!v.review &&
            v.approval.operator === s.owner &&
            ordered(v.review.at, v.approval.at))) &&
        (v.status === "invalidated") === (v.invalidation !== null) &&
        (!v.invalidation ||
          ordered(
            v.savedAt,
            v.review?.at ?? v.savedAt,
            v.approval?.at ?? v.review?.at ?? v.savedAt,
            v.invalidation.at,
          )) &&
        (index === 0 ||
          ordered(s.history[index - 1]!.invalidation!.at, v.savedAt)) &&
        (v.status !== "draft" || (!v.review && !v.approval)) &&
        (v.status !== "reviewed" || (!!v.review && !v.approval)) &&
        (v.status !== "approved" || (!!v.review && !!v.approval)) &&
        v.ref ===
          reference(
            digest,
            s.runId,
            v.revision,
            v.repository,
            v.head,
            v.profile,
            v.plan,
          ) &&
        (index === s.history.length - 1 || v.status === "invalidated"),
    )
  );
}
function current(s: State, ref: string) {
  const v = s.history.at(-1);
  return v?.ref === ref ? v : undefined;
}
function replace(s: State, v: State["history"][number]): State {
  return { ...s, history: [...s.history.slice(0, -1), v] };
}
function ordered(...dates: string[]): boolean {
  return dates.every(
    (d, i) => i === 0 || Date.parse(d) >= Date.parse(dates[i - 1]!),
  );
}

function chronological(s: State, at: string): boolean {
  const observations = [
    ...s.history.flatMap((v) => [
      v.savedAt,
      v.review?.at,
      v.approval?.at,
      v.invalidation?.at,
    ]),
    ...s.questions.flatMap((q) => [q.askedAt, q.answer?.at]),
  ];
  return observations.every(
    (value) => value === undefined || ordered(value, at),
  );
}

const saveInput = z.strictObject({ ...base, profile: approvedProfile, plan });
const reviewInput = selected.extend({
  author: id,
  reviewer: id,
  reviewReceiptId: id,
  findings: z.array(z.enum(["must-fix", "should-fix", "nice-to-have"])),
});
const approvalInput = selected.extend({ approvalProofId: id });
const versionedSelection = selected.extend({
  expectedStateVersion: z.number().int().nonnegative().safe(),
});
const draftAttachmentInput = versionedSelection.extend({
  receipt: draftReviewReceipt,
});
const draftApprovalInput = versionedSelection.extend({ approvalProofId: id });
const draftPlanReviewFacts = z.strictObject({
  stateVersion: z.number().int().nonnegative().safe(),
  repository: z.string().startsWith("/"),
  baseline: head,
  settlement: z.strictObject({
    currentRequest: draftReviewRequest,
    receiptId: id,
    verifiedProvenance: draftReviewProvenance,
    verifiedResult: draftReviewResult,
  }),
  freshThread: z.strictObject({
    threadId: id,
    invocationId: id,
    attemptId: id,
  }),
});
const draftPlanApprovalFacts = z.strictObject({
  review: draftPlanReviewFacts,
  authority: z.strictObject({
    operator: id,
    proofId: id,
    planRef: id,
    reviewReceiptId: id,
  }),
});

/** Observations supplied by the trusted verifier and fresh-thread registry. */
export type DraftPlanReviewFacts = DeepReadonly<
  z.infer<typeof draftPlanReviewFacts>
>;
/** Approval additionally needs authenticated human authority for this exact review. */
export type DraftPlanApprovalFacts = DeepReadonly<
  z.infer<typeof draftPlanApprovalFacts>
>;
const currentDraftPlanApproval = z.strictObject({
  state,
  facts: draftPlanApprovalFacts,
});

export type CurrentDraftPlanApproval = DeepReadonly<
  z.infer<typeof currentDraftPlanApproval>
>;

/** Read the sole current approval with independent review and human proof verification
 * from the same private snapshot. Return null if that evidence cannot be verified. */
export type CurrentDraftPlanApprovalReader = (
  runId: string,
) => CurrentDraftPlanApproval | null;

/** Supplied separately from the command. The effect supplies its own observed version. */
export type PlanAuthorizationContext = Readonly<{
  expectedStateVersion: number;
  readCurrentApproval: CurrentDraftPlanApprovalReader;
}>;

type VerifiedDraftPlanApproval = Readonly<{
  state: PlanState;
  stateVersion: number;
}>;

type PlanAuthorizationDecision =
  | ReturnType<typeof rejected>
  | Readonly<{
      kind: "eligible";
      planRef: string;
      verifiedApproval?: VerifiedDraftPlanApproval;
    }>;

const replacementInput = selected.extend({ reason: id });
const questionInput = z.strictObject({
  ...base,
  questionId: id,
  consequence: id,
  recommendation: id,
});
const answerInput = z.strictObject({
  ...base,
  questionId: id,
  generation: z.number().int().positive(),
  answer: id,
  answerKind: z.enum(["clarification", "requirement-change"]),
});

type PlanInput = {
  state: State;
  operator: string;
  digest: Digest;
  at?: string;
};

function parseBounded<T>(schema: z.ZodType<T>, raw: unknown): T | null {
  if (!bounded(raw)) return null;
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function validatePlanInput<T extends PlanInput>(
  schema: z.ZodType<T>,
  raw: unknown,
): T | null {
  const input = parseBounded(schema, raw);
  if (!input) return null;
  const { state, digest, at, operator } = input;
  if (!validState(state, digest)) return null;
  if (at !== undefined && !chronological(state, at)) return null;
  return state.owner === operator ? input : null;
}

function validPlanGraph({ cards }: z.infer<typeof plan>) {
  const ids = new Set(cards.map((card) => card.id));
  for (const card of cards) {
    const conflicts = card.editConflicts ?? [];
    if (conflicts.some((id) => id === card.id || !ids.has(id))) return false;
    if (new Set(conflicts).size !== conflicts.length) return false;
  }
  return (
    validateGraph({
      cards: cards.map(({ id, dependsOn }) => ({ id, dependsOn })),
    }).kind === "valid"
  );
}

function matchesApprovedScope({ plan, profile }: z.infer<typeof saveInput>) {
  if (plan.cards.length !== profile.cards.length) return false;
  return plan.cards.every((card) => {
    const approved = profile.cards.find((item) => item.id === card.id);
    if (!approved || card.allowedFiles.length !== approved.allowedFiles.length)
      return false;
    const allowed = new Set(approved.allowedFiles);
    return (
      allowed.size === approved.allowedFiles.length &&
      new Set(card.allowedFiles).size === card.allowedFiles.length &&
      card.allowedFiles.every((path) => allowed.has(path))
    );
  });
}

function validateSaveInput(raw: unknown) {
  const input = validatePlanInput(saveInput, raw);
  if (!input) return null;
  const { state, profile, operator, at, plan } = input;
  if (state.questions.some((question) => !question.answer)) return null;
  if (
    profile.identity.operator !== operator ||
    profile.target.repository !== state.repository
  )
    return null;
  const previous = state.history.at(-1);
  if (
    previous &&
    (previous.profile.version > profile.version ||
      previous.status !== "invalidated" ||
      !previous.invalidation ||
      !ordered(previous.invalidation.at, at))
  )
    return null;
  if (!validPlanGraph(plan) || !matchesApprovedScope(input)) return null;
  return input;
}

export function savePlan(raw: unknown) {
  const input = validateSaveInput(raw);
  if (!input) return rejected();
  const { state: s, at, digest, profile, plan: p } = input;
  const revision = s.revision + 1;
  const v: State["history"][number] = {
    ref: reference(digest, s.runId, revision, s.repository, s.head, profile, p),
    revision,
    repository: s.repository,
    head: s.head,
    profile,
    plan: p,
    savedAt: at,
    status: "draft",
    review: null,
    approval: null,
    invalidation: null,
  };
  if (v.ref === "invalid") return rejected();
  return freeze({
    kind: "saved" as const,
    state: { ...s, revision, history: [...s.history, v] },
  });
}

export function reviewPlan(raw: unknown) {
  const input = validatePlanInput(reviewInput, raw);
  if (!input) return rejected();
  const {
    state: s,
    at,
    planRef,
    author,
    reviewer,
    reviewReceiptId,
    findings,
  } = input;
  const v = current(s, planRef);
  if (
    s.questions.some((q) => !q.answer) ||
    !v ||
    v.head !== s.head ||
    // The legacy receipt ID alone has no authority for a JVM draft.
    v.profile.version !== 1 ||
    v.status !== "draft" ||
    v.plan.author !== author ||
    author === reviewer ||
    !ordered(v.savedAt, at) ||
    findings.some((f) => f !== "nice-to-have")
  )
    return rejected();
  return freeze({
    kind: "reviewed" as const,
    state: replace(s, {
      ...v,
      status: "reviewed",
      review: { reviewer, at, receiptId: reviewReceiptId },
    }),
  });
}

function verifiedDraftPass(
  input: z.infer<typeof versionedSelection>,
  v: PlanVersion,
  receipt: DraftReviewReceipt,
  facts: DraftPlanReviewFacts,
): boolean {
  const { state: s, digest, at, expectedStateVersion } = input;
  const { stateVersion, repository, baseline, settlement, freshThread } = facts;
  const { provenance } = receipt;
  const { request, charge } = provenance;
  if (v.profile.version !== 2 || charge.status !== "settled") return false;
  const { draftCapUsd } = v.profile.runtime.billingPolicy;
  const scale = Math.max(
    decimalScale(charge.amountUsd),
    decimalScale(draftCapUsd),
  );
  return (
    expectedStateVersion === stateVersion &&
    request.expectedVersion <= stateVersion &&
    repository === s.repository &&
    baseline === s.head &&
    v.head === baseline &&
    s.questions.every(
      (q) => q.answer && ordered(q.answer.at, request.reservedAt),
    ) &&
    request.scope.questionsDigest ===
      draftReviewQuestionsDigest(s.questions, digest) &&
    scaledInteger(charge.amountUsd, scale) <=
      scaledInteger(draftCapUsd, scale) &&
    ordered(provenance.recordedAt, at) &&
    requestMatchesPlan(request, s, v, digest) &&
    freshThread.threadId === provenance.threadId &&
    freshThread.invocationId === provenance.invocationId &&
    freshThread.attemptId === request.attemptId &&
    !reusedReviewIdentity(s, receipt) &&
    draftReviewReceiptMatches(receipt, settlement)
  );
}

/** An attachment or replay needs current, independently supplied facts. */
export function attachDraftReview(raw: unknown, rawFacts: unknown) {
  const input = validatePlanInput(draftAttachmentInput, raw);
  if (!input) return rejected();
  const facts = parseBounded(draftPlanReviewFacts, rawFacts);
  if (!facts) return rejected();
  const { state: s, at, planRef, receipt } = input;
  const v = current(s, planRef);
  if (
    !v ||
    v.status === "invalidated" ||
    !verifiedDraftPass(input, v, receipt, facts)
  )
    return rejected();
  if (v.status !== "draft") {
    return canonical(v.review?.draftReceipt) === canonical(receipt)
      ? freeze({ kind: "replayed" as const, state: s })
      : rejected();
  }
  return freeze({
    kind: "reviewed" as const,
    state: replace(s, {
      ...v,
      status: "reviewed",
      review: {
        reviewer: receipt.provenance.request.reviewerId,
        at,
        receiptId: receipt.id,
        draftReceipt: receipt,
      },
    }),
  });
}

/** This decision records human approval of the verified draft; execution has a separate gate. */
export function approveDraftPlan(raw: unknown, rawFacts: unknown) {
  const input = validatePlanInput(draftApprovalInput, raw);
  if (!input) return rejected();
  const facts = parseBounded(draftPlanApprovalFacts, rawFacts);
  if (!facts) return rejected();
  const { state: s, operator, at, planRef, approvalProofId } = input;
  const { authority, review } = facts;
  const v = current(s, planRef);
  const receipt = v?.review?.draftReceipt;
  if (
    !v ||
    !receipt ||
    v.status === "invalidated" ||
    authority.operator !== operator ||
    authority.proofId !== approvalProofId ||
    authority.planRef !== planRef ||
    authority.reviewReceiptId !== receipt.id ||
    !verifiedDraftPass(input, v, receipt, review)
  )
    return rejected();
  if (v.status === "approved") {
    return v.approval?.proofId === approvalProofId
      ? freeze({ kind: "replayed" as const, state: s })
      : rejected();
  }
  return recordApproval(s, v, { operator, at, proofId: approvalProofId });
}

function recordApproval(
  s: State,
  v: PlanVersion,
  approval: NonNullable<PlanVersion["approval"]>,
) {
  return freeze({
    kind: "approved" as const,
    state: replace(s, { ...v, status: "approved", approval }),
  });
}

export function approvePlan(raw: unknown) {
  const input = validatePlanInput(approvalInput, raw);
  if (!input) return rejected();
  const { state: s, operator, at, planRef, approvalProofId } = input;
  const v = current(s, planRef);
  if (
    s.questions.some((q) => !q.answer) ||
    !v ||
    v.head !== s.head ||
    v.profile.version !== 1 ||
    v.status !== "reviewed" ||
    !v.review ||
    !ordered(v.savedAt, v.review.at, at)
  )
    return rejected();
  return recordApproval(s, v, { operator, at, proofId: approvalProofId });
}

function verifyCurrentDraftApproval(
  input: z.infer<typeof auth>,
  approval: NonNullable<PlanVersion["approval"]>,
  context: PlanAuthorizationContext | undefined,
): VerifiedDraftPlanApproval | null {
  if (!context) return null;
  const { expectedStateVersion } = context;
  if (!Number.isSafeInteger(expectedStateVersion) || expectedStateVersion < 0)
    return null;
  const observation = parseBounded(
    currentDraftPlanApproval,
    context.readCurrentApproval(input.state.runId),
  );
  if (
    !observation ||
    observation.facts.review.stateVersion !== expectedStateVersion ||
    canonical(observation.state) !== canonical(input.state)
  )
    return null;
  const replay = approveDraftPlan(
    {
      state: observation.state,
      digest: input.digest,
      operator: approval.operator,
      planRef: input.planRef,
      at: approval.at,
      approvalProofId: approval.proofId,
      expectedStateVersion,
    },
    observation.facts,
  );
  return replay.kind === "replayed"
    ? { state: replay.state, stateVersion: expectedStateVersion }
    : null;
}

export function evaluatePlanAuthorization(
  raw: unknown,
  context?: PlanAuthorizationContext,
): PlanAuthorizationDecision {
  const input = validatePlanInput(auth, raw);
  if (!input) return rejected();
  const { state: s, operator, planRef, repository, head: observedHead } = input;
  const v = current(s, planRef);
  if (
    s.questions.some((q) => !q.answer) ||
    !v ||
    v.status !== "approved" ||
    !v.review ||
    !v.approval ||
    v.approval.operator !== operator ||
    repository !== s.repository ||
    v.head !== observedHead ||
    s.head !== observedHead ||
    !ordered(v.savedAt, v.review.at, v.approval.at)
  )
    return rejected();
  if (v.profile.version === 1)
    return freeze({ kind: "eligible" as const, planRef });
  const verifiedApproval = verifyCurrentDraftApproval(
    input,
    v.approval,
    context,
  );
  return verifiedApproval
    ? freeze({ kind: "eligible" as const, planRef, verifiedApproval })
    : rejected();
}

export function replan(raw: unknown) {
  const input = validatePlanInput(replacementInput, raw);
  if (!input) return rejected();
  const { state: s, planRef, at, reason } = input;
  const v = current(s, planRef);
  if (
    !v ||
    v.status === "invalidated" ||
    !ordered(
      v.savedAt,
      v.review?.at ?? v.savedAt,
      v.approval?.at ?? v.review?.at ?? v.savedAt,
      at,
    )
  )
    return rejected();
  return freeze({
    kind: "replanned" as const,
    state: replace(s, {
      ...v,
      status: "invalidated",
      invalidation: { reason, at },
    }),
  });
}

export function askQuestion(raw: unknown) {
  const input = validatePlanInput(questionInput, raw);
  if (!input) return rejected();
  const { state: s, at, questionId, consequence, recommendation } = input;
  const active = s.history.at(-1);
  if (
    (active !== undefined &&
      !ordered(
        active.savedAt,
        active.review?.at ?? active.savedAt,
        active.approval?.at ?? active.review?.at ?? active.savedAt,
        active.invalidation?.at ??
          active.approval?.at ??
          active.review?.at ??
          active.savedAt,
        at,
      )) ||
    s.questions.some((q) => q.id === questionId && !q.answer) ||
    (active && active.status !== "draft" && active.status !== "invalidated")
  )
    return rejected();
  const generation = s.questions.filter((q) => q.id === questionId).length + 1;
  return freeze({
    kind: "asked" as const,
    state: {
      ...s,
      questions: [
        ...s.questions,
        {
          id: questionId,
          generation,
          consequence,
          recommendation,
          askedAt: at,
          answer: null,
        },
      ],
    },
  });
}

export function answerQuestion(raw: unknown) {
  const input = validatePlanInput(answerInput, raw);
  if (!input) return rejected();
  const { state: s, at, questionId, generation, answer, answerKind } = input;
  const q = s.questions.find(
    (item) => item.id === questionId && item.generation === generation,
  );
  if (
    !q ||
    (s.history.at(-1) !== undefined &&
      !ordered(s.history.at(-1)!.savedAt, at)) ||
    q.answer ||
    !ordered(q.askedAt, at)
  )
    return rejected();
  const questions = s.questions.map((item) =>
    item === q
      ? { ...item, answer: { text: answer, kind: answerKind, at } }
      : item,
  );
  const active = s.history.at(-1);
  const next =
    answerKind === "requirement-change" &&
    active &&
    active.status !== "invalidated"
      ? replace(s, {
          ...active,
          status: "invalidated",
          invalidation: { reason: answer, at },
        })
      : s;
  return freeze({ kind: "answered" as const, state: { ...next, questions } });
}
