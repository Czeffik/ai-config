import { randomUUID } from "node:crypto";
import { z } from "zod";
import { approvedProfile } from "../../domain/contracts.js";
import {
  answerAndReplan,
  type ExecutionAnswerIntent,
} from "../../domain/delivery/answers.js";
import {
  answerQuestion,
  approvePlan,
  askQuestion,
  replan,
  reviewPlan,
  savePlan,
} from "../../domain/plans/lifecycle.js";
import { transitionPlan } from "../../domain/plans/transition.js";
import {
  CliError,
  confirmation,
  required,
  type Request,
} from "../../interfaces/cli/cli.js";
import {
  submitOperatorAnswer,
  type OperatorDecision,
} from "../processes/operator-answers.js";
import { schedule } from "../sqlite/attempts.js";
import type { Run } from "../sqlite/ledger.js";
import type { Storage } from "../sqlite/storage.js";
import { hash } from "./repository.js";
import { observePlanBaseline } from "./baseline.js";
import {
  assertApproval,
  newAuthority,
  storedReview,
  withManualWriter,
  type ManualPorts,
} from "./store.js";

export function currentPlan(run: Run, requested?: string | boolean) {
  const plan = run.state.history.at(-1);
  if (!plan || (requested !== undefined && requested !== plan.ref))
    throw new CliError(
      "conflict",
      "Supply the exact current plan reference shown by plan or status.",
    );
  return plan;
}

const input = z.strictObject({ profile: approvedProfile, plan: z.unknown() });
const actionTable = {
  "save-plan": "save",
  "plan-review": "review",
  approve: "approve",
  ask: "ask",
  decide: "answer",
  replan: "replan",
} as const;
type Action = keyof typeof actionTable;
export function decisionFields(
  request: Request,
): Pick<
  OperatorDecision,
  "questionId" | "generation" | "answerKind" | "answer"
> {
  const raw = required(request, "generation");
  const generation = Number(raw);
  const answerKind = required(request, "kind");
  if (
    !/^[1-9][0-9]*$/.test(raw) ||
    !Number.isSafeInteger(generation) ||
    (answerKind !== "clarification" && answerKind !== "requirement-change")
  )
    throw new CliError(
      "usage",
      "Supply a positive question generation and an exact decision kind.",
      2,
    );
  return {
    questionId: request.args[1]!,
    generation,
    answerKind,
    answer: required(request, "answer"),
  };
}

function validatePlanInput(raw: unknown, repository: string) {
  const parsed = input.safeParse(raw);
  if (!parsed.success)
    throw new CliError(
      "usage",
      "Provide a version-1 profile and a plan in the JSON document.",
      2,
    );
  const { target } = parsed.data.profile;
  if (target.repository !== repository)
    throw new CliError(
      "git-state",
      "The profile repository differs from the recorded run.",
    );
  return parsed.data;
}

export async function planCommand(
  request: Request,
  action: Action,
  store: Storage,
  run: Run,
  operator: string,
  readInput: () => Promise<unknown>,
) {
  confirmation(request);
  const state = run.state;
  const base = { state, operator, at: new Date().toISOString(), digest: hash };
  const authority = newAuthority(operator);
  let fields: unknown;
  let reviewReceiptId: string | undefined;
  let result: ReturnType<
    | typeof savePlan
    | typeof reviewPlan
    | typeof approvePlan
    | typeof askQuestion
    | typeof answerQuestion
    | typeof replan
  >;
  let observe = () => observePlanBaseline(store, run);
  switch (action) {
    case "save-plan": {
      const previous = state.history.at(-1);
      if (previous || request.flags.ref !== undefined)
        currentPlan(run, required(request, "ref"));
      const document = validatePlanInput(await readInput(), state.repository);
      const { target } = document.profile;
      observe = () =>
        observePlanBaseline(store, run, target.branch, target.mainTip);
      fields = { ...base, ...document };
      result = savePlan(fields);
      break;
    }
    case "plan-review": {
      const plan = currentPlan(run, required(request, "ref"));
      reviewReceiptId = required(request, "receipt");
      const review = storedReview(store, reviewReceiptId, run, plan.ref);
      observe = () =>
        observePlanBaseline(
          store,
          run,
          plan.profile.target.branch,
          plan.profile.target.mainTip,
        );
      fields = {
        ...base,
        planRef: plan.ref,
        author: review.author,
        reviewer: review.reviewer,
        reviewReceiptId,
        findings: [],
      };
      result = reviewPlan(fields);
      break;
    }
    case "approve": {
      const plan = currentPlan(run, required(request, "ref"));
      if (!plan.review)
        throw new CliError(
          "untrusted-evidence",
          "Consume the trusted independent plan-review receipt before approving.",
        );
      storedReview(store, plan.review.receiptId, run, plan.ref);
      observe = () =>
        observePlanBaseline(
          store,
          run,
          plan.profile.target.branch,
          plan.profile.target.mainTip,
        );
      fields = {
        ...base,
        planRef: plan.ref,
        approvalProofId: authority.proofId,
      };
      result = approvePlan(fields);
      break;
    }
    case "ask": {
      if (state.history.length || request.flags.ref !== undefined)
        currentPlan(run, required(request, "ref"));
      fields = {
        ...base,
        questionId: request.args[1],
        consequence: required(request, "consequence"),
        recommendation: required(request, "recommendation"),
      };
      result = askQuestion(fields);
      break;
    }
    case "decide": {
      if (state.history.length || request.flags.ref !== undefined)
        currentPlan(run, required(request, "ref"));
      fields = { ...base, ...decisionFields(request) };
      result = answerQuestion(fields);
      break;
    }
    case "replan": {
      const plan = currentPlan(run, required(request, "ref"));
      observe = () =>
        observePlanBaseline(
          store,
          run,
          plan.profile.target.branch,
          undefined,
          null,
        );
      fields = {
        ...base,
        planRef: plan.ref,
        reason: required(request, "reason"),
      };
      result = replan(fields);
      break;
    }
  }
  if (result.kind === "rejected")
    throw new CliError(
      "conflict",
      "The current plan or question does not admit that decision. Inspect its state and generation.",
    );
  observe();
  const eventId = randomUUID();
  await withManualWriter(store, run, async (ports) => {
    observe();
    if (ports.recordAuthority(authority) !== "recorded")
      throw new CliError(
        "unauthorized",
        "Could not record current owner authority.",
      );
    const outcome = await transitionPlan(
      {
        action: actionTable[action],
        command: fields,
        expectedStateVersion: run.version,
        eventId,
        authority,
        ...(reviewReceiptId ? { reviewReceiptId } : {}),
      },
      ports.transition,
    );
    if (outcome.kind !== "recorded")
      throw new CliError(
        "conflict",
        "The trusted evidence or plan state changed. Inspect status before retrying.",
      );
  });
  return {
    data: {
      kind: result.kind,
      runId: state.runId,
      planRef: result.state.history.at(-1)?.ref ?? null,
      eventId,
      questions: result.state.questions.filter((q) => !q.answer),
    },
  };
}

function executionQuestion(
  store: Storage,
  decision: OperatorDecision,
  run: Run,
) {
  const { runId, planRef, questionId, generation } = decision;
  const scope = [runId, planRef];
  const found = store.read((tx) => ({
    question: tx.get<
      | ExecutionAnswerIntent["previousQuestion"]
      | ExecutionAnswerIntent["question"]
    >("execution-question", [...scope, questionId, generation]),
    generation: tx.get<number>("question-generation", [...scope, questionId]),
    links: tx.get("links", scope) ?? [],
    workerEffects: schedule(tx, run)?.workerEffects ?? [],
  }));
  if (!found.question || found.generation !== generation)
    throw new CliError(
      "not-found",
      "No current execution question matches that run, plan and generation.",
    );
  return { ...found, question: found.question };
}

export async function applyExecutionAnswer(
  store: Storage,
  run: Run,
  decision: OperatorDecision,
  ports: Pick<ManualPorts, "recordAuthority">,
  answerPort: ManualPorts["questions"]["answer"],
  observeHead: () => string,
  eventId: string = randomUUID(),
) {
  const { planRef, operator, generation, answer, answerKind } = decision;
  currentPlan(run, planRef);
  assertApproval(store, run, operator);
  const { question, links, workerEffects } = executionQuestion(
    store,
    decision,
    run,
  );
  const observedHead = observeHead();
  const authority = newAuthority(operator);
  if (ports.recordAuthority(authority) !== "recorded")
    throw new CliError(
      "unauthorized",
      "Could not record current owner authority.",
    );
  const outcome = await answerAndReplan(
    {
      state: run.state,
      operator,
      digest: hash,
      planRef,
      authority,
      expectedVersion: run.version,
      eventId,
      observedHead,
      links,
      workerEffects,
      question: { ...question, answer: null },
      generation,
      answer,
      answerKind,
      at: new Date().toISOString(),
    },
    answerPort,
  );
  if (outcome.kind !== "answered")
    throw new CliError(
      "conflict",
      "The question or execution evidence does not admit that decision.",
    );
  return outcome;
}

export async function answerExecution(
  request: Request,
  store: Storage,
  run: Run,
  operator: string,
  observeHead: (run: Run, planRef: string) => string,
) {
  confirmation(request);
  const plan = currentPlan(run, required(request, "ref"));
  assertApproval(store, run, operator);
  const decision = {
    ...decisionFields(request),
    runId: run.state.runId,
    planRef: plan.ref,
    operator,
  } as const;
  executionQuestion(store, decision, run);
  const routed = await submitOperatorAnswer(store, decision);
  if (routed?.kind === "rejected")
    throw new CliError(routed.category, routed.message);
  if (routed) return { data: routed };
  return withManualWriter(store, run, async (ports) => ({
    data: await applyExecutionAnswer(
      store,
      run,
      decision,
      ports,
      ports.questions.answer,
      () => observeHead(run, plan.ref),
    ),
  }));
}
