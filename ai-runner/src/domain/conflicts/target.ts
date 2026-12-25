import {
  gitObject,
  id,
  sameOwner,
  type Owner,
} from "../coordination/identity.js";

export type TargetBranches = Readonly<{
  repository: string;
  taskRef: string;
  taskHead: string;
  mainRef: string;
  mainTip: string;
}>;

export type TargetPin = TargetBranches &
  Readonly<{
    id: string;
    owner: Owner;
    approvedMainTip: string;
    previousMainTip: string;
    planReviewId: string;
    approvalProofId: string;
  }>;

export function sameTargetBranches(a: TargetBranches, b: TargetBranches) {
  return (
    a.repository === b.repository &&
    a.taskRef === b.taskRef &&
    a.taskHead === b.taskHead &&
    a.mainRef === b.mainRef &&
    a.mainTip === b.mainTip
  );
}

export type TargetDeliveryHistory = Readonly<{
  baseline: string;
  links: readonly Readonly<{ id: string; parent: string; commit: string }>[];
}>;

/** The caller validates every card receipt before relying on this chain. The
 * immutable main pin can follow its recorded task HEAD through direct children. */
function includesPinnedHead(
  history: TargetDeliveryHistory,
  pinnedHead: string,
  currentHead: string,
) {
  let head = history.baseline;
  let found = head === pinnedHead;
  for (const link of history.links) {
    if (link.parent !== head) return false;
    head = link.commit;
    found ||= head === pinnedHead;
  }
  return found && head === currentHead;
}

export function targetPinMatches(
  pin: TargetPin,
  branches: TargetBranches,
  owner: Owner,
  approvedMainTip: string,
  planReviewId: string | undefined,
  approvalProofId: string | undefined,
  history: TargetDeliveryHistory,
) {
  return (
    id.safeParse(pin.id).success &&
    pin.repository === branches.repository &&
    pin.taskRef === branches.taskRef &&
    pin.mainRef === branches.mainRef &&
    pin.mainTip === branches.mainTip &&
    includesPinnedHead(history, pin.taskHead, branches.taskHead) &&
    sameOwner(pin.owner, owner) &&
    pin.approvedMainTip === approvedMainTip &&
    gitObject.safeParse(pin.previousMainTip).success &&
    pin.previousMainTip !== pin.mainTip &&
    pin.planReviewId === planReviewId &&
    pin.approvalProofId === approvalProofId
  );
}
