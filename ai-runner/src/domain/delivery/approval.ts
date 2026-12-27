import {
  evaluatePlanAuthorization,
  type CurrentDraftPlanApprovalReader,
  type PlanState,
} from "../plans/lifecycle.js";

type PlanRequest = {
  digest: (value: string) => string;
  operator: string;
  authority: { actor: string };
  planRef: string;
  expectedVersion?: number;
};
type Version = PlanState["history"][number];
type ApprovedPlanSnapshot = {
  state: PlanState;
  active: Version & {
    review: NonNullable<Version["review"]>;
    approval: NonNullable<Version["approval"]>;
  };
};

export interface PlanApprovalLookup {
  readCurrentApproval?: CurrentDraftPlanApprovalReader;
}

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

export function isApprovedPlan(
  snapshot: ReturnType<typeof planSnapshot>,
  request: PlanRequest,
  lookup?: PlanApprovalLookup,
): snapshot is ApprovedPlanSnapshot {
  return approvedPlanSnapshot(snapshot, request, lookup) !== null;
}

// Carry the independently verified state to the guarded writer when one is available.
export function approvedPlanSnapshot(
  snapshot: ReturnType<typeof planSnapshot>,
  request: PlanRequest,
  lookup?: PlanApprovalLookup,
): ApprovedPlanSnapshot | null {
  if (!snapshot || request.authority.actor !== request.operator) return null;
  const { state, active } = snapshot;
  if (
    !active ||
    typeof active !== "object" ||
    !("head" in active) ||
    !("repository" in state)
  )
    return null;
  const { expectedVersion } = request;
  const readCurrentApproval = lookup?.readCurrentApproval?.bind(lookup);
  const authorization = evaluatePlanAuthorization(
    {
      state,
      digest: request.digest,
      planRef: request.planRef,
      operator: request.operator,
      repository: state.repository,
      head: active.head,
    },
    readCurrentApproval && expectedVersion !== undefined
      ? { expectedStateVersion: expectedVersion, readCurrentApproval }
      : undefined,
  );
  if (
    authorization.kind !== "eligible" ||
    !Array.isArray(state.history) ||
    state.history.at(-1) !== active ||
    !("review" in active) ||
    !active.review ||
    !("approval" in active) ||
    !active.approval
  )
    return null;
  const approvedState =
    authorization.verifiedApproval?.state ?? (state as PlanState);
  const current = approvedState.history.at(-1);
  if (!current?.review || !current.approval) return null;
  const { review, approval } = current;
  return { state: approvedState, active: { ...current, review, approval } };
}
