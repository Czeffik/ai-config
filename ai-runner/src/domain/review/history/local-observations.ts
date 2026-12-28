import type { ReviewAttempt } from "../../local-review-history.js";
import type { ReviewRound, Response } from "../../local-review-policy.js";
import { byteLength, historyLimits, type Json } from "./bounds.js";
import type { HistoryRole } from "./checkpoints.js";
import { policyContext } from "./policy-context.js";
import {
  policyReviews,
  verifyPolicyCandidate,
  verifyPolicyEvidence,
} from "./policy-evidence.js";
import type { Snapshot } from "./snapshots.js";
import {
  codeBaseline,
  openLocalHistory,
  planningBaseline,
  localHistoryReason,
  requireSafeEvidence,
  stopHistory,
  type LocalHistoryPorts,
} from "./workflow.js";

type Plan = Json & {
  readonly acceptanceCriteria: readonly string[];
  readonly tasks: readonly { id: string }[];
};
export function codeMilestone(plan: { tasks: readonly { id: string }[] }) {
  return "aggregate:" + plan.tasks.map((task) => task.id).join(",");
}

export function startJournal(
  ports: LocalHistoryPorts,
  requirement: string,
  recipe: string,
) {
  const history = openLocalHistory(ports);
  try {
    const baseline = planningBaseline(history, ports, requirement, recipe);
    history.save(baseline);
    if (!history.check(baseline, ports.baselineCheck).passed)
      stopHistory("Baseline Java checks failed before model launch.");
    return policyJournal(ports, history, baseline, baseline);
  } catch (error) {
    history.stopped(localHistoryReason(error));
    throw error;
  }
}

export function policyJournal(
  ports: LocalHistoryPorts,
  history: ReturnType<typeof openLocalHistory>,
  initial: Snapshot,
  prepared: Snapshot,
) {
  let baseline = initial;
  let current = prepared;
  let round = initial.scope.artifact === "code" ? 1 : 0;
  const setRound = (value: number) => {
    round = value;
    history.at({ phase: baseline.scope.artifact, round });
  };
  setRound(round);
  function parent() {
    return (
      policyReviews(history.read(), baseline.scope.artifact).at(-1)
        ?.candidateRef ?? null
    );
  }
  function responses(
    attemptId: string,
    replies: readonly Response[],
    summary?: string,
    withheldPaths?: readonly string[],
  ) {
    if (replies.length || summary !== undefined)
      history.record({
        kind: "policy-responses",
        attemptId,
        candidateRef: current.ref,
        responses: replies,
        ...(withheldPaths ? { withheldPaths } : {}),
        ...(summary === undefined ? {} : { summary }),
      });
  }
  return {
    ref: () => current.ref,
    context: (role: HistoryRole, data: object) =>
      policyContext(history.read(), baseline, current, role, data, ports.diff),
    async attempt<T>(
      request: {
        role: HistoryRole;
        taskId: string;
        prompt: string;
        schema: object;
      },
      ask: (utc: string) => Promise<T>,
      observed: () => ReviewAttempt | undefined,
    ) {
      requireSafeEvidence(request);
      if (
        byteLength(request.prompt) +
          byteLength(JSON.stringify(request.schema)) >
        historyLimits.packet
      )
        stopHistory("packet-bound-exceeded");
      const { role, taskId } = request;
      if (role === "planner" || role === "corrector") setRound(round + 1);
      const id = role + "." + taskId;
      return (
        await history.attempt(role, taskId, current, ask, {
          id,
          observed: () => {
            const result = observed();
            return result?.attemptId === id ? result : undefined;
          },
        })
      ).response;
    },
    draft(
      plan: Plan,
      changed: boolean,
      author: string,
      replies: readonly Response[],
    ) {
      if (changed) {
        current = history.create({
          ...baseline,
          scope: { ...baseline.scope, criteria: plan.acceptanceCriteria },
          baselineRef: baseline.ref,
          parentRef: parent(),
          plan,
        });
        history.save(current);
      }
      responses(author, replies);
    },
    reviewed(evaluation: ReviewRound) {
      history.record({
        kind: "policy-review",
        candidateRef: current.ref,
        attemptId: evaluation.subject.attempt.attemptId,
        evaluation,
      });
    },
    async approval<T>(
      invoke: (ref: string) => Promise<T>,
      accepted: (choice: T) => boolean,
    ) {
      history.current(current);
      if (parent() !== current.ref) stopHistory("stale-plan-reference");
      history.record({ kind: "approval-intent", planRef: current.ref });
      const decision = await invoke(current.ref);
      history.record({
        kind: "approval-observed",
        planRef: current.ref,
        decision: accepted(decision) ? "approved" : "declined",
      });
      history.current(current, "The repository changed before implementation.");
      return decision;
    },
    beginCode(plan: Plan) {
      baseline = codeBaseline(history, baseline, current, codeMilestone(plan));
      current = baseline;
      setRound(1);
    },
    apply(
      edits: readonly { path: string; content: string }[],
      invoke: () => void,
      summary: string,
    ) {
      current = history.apply(
        current,
        { ...baseline, baselineRef: baseline.ref, parentRef: parent() },
        edits,
        invoke,
        summary,
      );
    },
    responses,
    check<T extends { passed: boolean; output: string }>(invoke: () => T) {
      let result: T;
      history.check(current, () => (result = invoke()));
      return result!;
    },
    confirm() {
      const validate =
        initial.scope.artifact === "plan"
          ? verifyPolicyEvidence
          : verifyPolicyCandidate;
      const result = validate(
        {
          checkpoint: history.read(),
          current: ports.observe(),
          planRef: baseline.approvedPlanRef!,
        },
        ports.sha256,
      );
      if (result.kind === "refused") stopHistory(result.reason);
    },
    stopped: history.stopped,
  };
}

export type PolicyJournal = ReturnType<typeof policyJournal>;
