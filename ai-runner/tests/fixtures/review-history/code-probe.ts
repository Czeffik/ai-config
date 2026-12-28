import {
  codeMilestone,
  type Check,
  type Edit,
  type Plan,
  type Ports,
} from "../../../src/domain/local.js";
import type { HistoryPort } from "../../../src/domain/review/history/checkpoints.js";
import {
  reviewDiff,
  sha256,
} from "../../../src/infrastructure/review-history/diff.js";
import { observedSnapshot, timelineFixture } from "./timeline.js";
import { utc, type historyFixture } from "./workspace.js";

export const clean = {
  findings: [],
  risks: [],
  confirmations: [],
  rechecks: [],
};
export const passing: Check = { passed: true, output: "Fixture check passed." };

export function codeProbe(
  fixture: Pick<ReturnType<typeof historyFixture>, "workspace" | "report">,
  input: Readonly<{
    image: string;
    requirement: string;
    plan: Plan;
    edits: readonly Edit[];
    baselineCheck?: () => Check;
    earlierPlan?: Plan;
  }>,
) {
  const { workspace } = fixture;
  const timeline = timelineFixture(fixture);
  const baseline = observedSnapshot({
    ...timeline.base,
    scope: {
      ...timeline.base.scope,
      requirement: input.requirement,
      criteria: [],
    },
    recipe: `Compile Java and run the local workspace checks using the pinned image ${input.image}.`,
  });
  timeline.draft(baseline, 0);
  timeline.save({
    phase: "plan",
    round: 0,
    kind: "check-started",
    checkId: "baseline",
    candidateRef: baseline.ref,
    recipe: baseline.recipe,
  });
  const check = (input.baselineCheck ?? workspace.check)();
  if (!check.passed) throw Error(check.output);
  timeline.save({
    phase: "plan",
    round: 0,
    kind: "check-completed",
    checkId: "baseline",
    candidateRef: baseline.ref,
    ...check,
  });

  const drafts = [];

  for (const plan of [
    ...(input.earlierPlan ? [input.earlierPlan] : []),
    input.plan,
  ]) {
    const draft = observedSnapshot({
      ...baseline,
      scope: { ...baseline.scope, criteria: plan.acceptanceCriteria },
      baselineRef: baseline.ref,
      parentRef: drafts.at(-1)?.ref ?? null,
      plan,
    });
    timeline.draft(draft, drafts.length + 1);
    const round = drafts.length + 1;
    const attemptId = "planReviewer.plan-" + round;
    timeline.attempt("plan", round, draft.ref, attemptId, "planReviewer");
    const digest = (data: unknown) =>
      sha256(new TextEncoder().encode(JSON.stringify(data)));
    timeline.save({
      phase: "plan",
      round,
      kind: "policy-review",
      candidateRef: draft.ref,
      attemptId,
      evaluation: {
        subject: {
          phase: "plan",
          round,
          baselineRef:
            "files:" + digest(baseline.files.map((f) => [f.path, f.content])),
          candidateRef: "plan:" + digest(plan),
          check: null,
          attempt: {
            role: "planReviewer",
            attemptId,
            status: "completed",
            usageKnown: null,
          },
        },
        review: clean,
        comments: [],
      },
    });
    drafts.push(draft);
  }
  const draft = drafts.at(-1)!;
  const codeBaseline = observedSnapshot({
    ...baseline,
    scope: {
      ...draft.scope,
      artifact: "code",
      milestone: codeMilestone(input.plan),
    },
    approvedPlanRef: draft.ref,
  });
  timeline.draft(codeBaseline, 0);
  workspace.apply(input.edits);
  const observed = workspace.historyObservation();
  if (observed.kind !== "observed") throw Error(observed.reason);
  const candidate = observedSnapshot({
    ...codeBaseline,
    baselineRef: codeBaseline.ref,
    files: observed.files,
  });
  timeline.draft(candidate, 1);
  const start = timeline.read();
  if (start.kind !== "verified") throw Error(start.reason);
  let cursor = start.checkpoint.cursor;
  const store: HistoryPort = {
    read: timeline.store.read,
    append: (expected, event, snapshot) => {
      const saved = timeline.store.append(expected, event, snapshot);
      if (saved.kind === "saved") cursor = saved.checkpoint.cursor;
      return saved;
    },
  };
  const history: Ports["history"] = {
    identity: timeline.identity,
    initial: cursor,
    store,
    image: input.image,
    diff: reviewDiff,
    sha256,
    observe: workspace.historyObservation,
    utc: () => utc,
    requested: () => ({ model: "fixture-model", effort: "high" }),
    usageKnown: () => null,
    baselineCheck: workspace.check,
  };
  return {
    command: {
      requirement: input.requirement,
      plan: input.plan,
      planRef: draft.ref,
    },
    history,
    drafts,
    read: () => store.read(cursor),
  };
}
