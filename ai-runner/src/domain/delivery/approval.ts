import {
  evaluatePlanAuthorization,
  type PlanState,
} from "../plans/lifecycle.js";

type PlanRequest = {
  digest: (value: string) => string;
  operator: string;
  authority: { actor: string };
  planRef: string;
};
type Version = PlanState["history"][number];

export function planSnapshot(state: unknown) {
  if (
    !state ||
    typeof state !== "object" ||
    !("history" in state) ||
    !Array.isArray(state.history)
  )
    return null;
  const active: unknown = state.history.at(-1);
  return { state, active };
}

// The lifecycle decision validates the full state and the last version, including
// the review and approval, before delivery can rely on either record.
export function isApprovedPlan(
  snapshot: ReturnType<typeof planSnapshot>,
  request: PlanRequest,
): snapshot is {
  state: PlanState;
  active: Version & {
    review: NonNullable<Version["review"]>;
    approval: NonNullable<Version["approval"]>;
  };
} {
  if (!snapshot) return false;
  const { state, active } = snapshot;
  return (
    !!active &&
    typeof active === "object" &&
    "head" in active &&
    "repository" in state &&
    evaluatePlanAuthorization({
      state,
      digest: request.digest,
      planRef: request.planRef,
      operator: request.operator,
      repository: state.repository,
      head: active.head,
    }).kind === "eligible" &&
    Array.isArray(state.history) &&
    state.history.at(-1) === active &&
    "review" in active &&
    !!active.review &&
    "approval" in active &&
    !!active.approval &&
    request.authority.actor === request.operator
  );
}
