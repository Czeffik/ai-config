import { z } from "zod";
import {
  approvedProfile,
  freeze,
  relativePattern,
  type DeepReadonly,
} from "../contracts.js";
import { validateGraph } from "./decisions.js";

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
  review: z.strictObject({ reviewer: id, at: time, receiptId: id }).nullable(),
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
function reference(
  digest: Digest,
  runId: string,
  revision: number,
  repository: string,
  gitHead: string,
  profile: unknown,
  contents: unknown,
): string {
  const hash = digest(
    canonical({
      version: 2,
      runId,
      revision,
      repository,
      head: gitHead,
      profile,
      plan: contents,
    }),
  );
  return /^[a-f0-9]{64}$/.test(hash) ? `sha256:${hash}` : "invalid";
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
        (!v.review ||
          (v.profile.version === 1 &&
            v.review.reviewer !== v.plan.author &&
            ordered(v.savedAt, v.review.at))) &&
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

function validatePlanInput<T extends PlanInput>(
  schema: z.ZodType<T>,
  raw: unknown,
): T | null {
  if (!bounded(raw)) return null;
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return null;
  const { state, digest, at, operator } = parsed.data;
  if (!validState(state, digest)) return null;
  if (at !== undefined && !chronological(state, at)) return null;
  return state.owner === operator ? parsed.data : null;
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

export function approvePlan(raw: unknown) {
  const input = validatePlanInput(approvalInput, raw);
  if (!input) return rejected();
  const { state: s, operator, at, planRef, approvalProofId } = input;
  const v = current(s, planRef);
  if (
    s.questions.some((q) => !q.answer) ||
    !v ||
    v.head !== s.head ||
    v.status !== "reviewed" ||
    !v.review ||
    !ordered(v.savedAt, v.review.at, at)
  )
    return rejected();
  return freeze({
    kind: "approved" as const,
    state: replace(s, {
      ...v,
      status: "approved",
      approval: { operator, at, proofId: approvalProofId },
    }),
  });
}

export function evaluatePlanAuthorization(raw: unknown) {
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
  return freeze({ kind: "eligible" as const, planRef });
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
