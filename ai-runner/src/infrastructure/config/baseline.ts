import { same } from "../../domain/coordination/identity.js";
import { validateDeliveryChain } from "../../domain/delivery/links.js";
import { CliError } from "../../interfaces/cli/cli.js";
import {
  authority,
  planReviewMatches,
  runOwner,
  type Approval,
  type Reader,
  type Run,
} from "../sqlite/ledger.js";
import type { Storage } from "../sqlite/storage.js";
import { observeLinkedCommit, observeRepository } from "./repository.js";
import { integrationRegistration } from "./store.js";

type Plan = Run["state"]["history"][number];
const gitState = (message: string) => new CliError("git-state", message);

function approvedOwnership(tx: Reader, run: Run, plan: Plan) {
  const owner = { ...runOwner(run), planRef: plan.ref };
  const proofId = plan.approval?.proofId;
  const reviewId = plan.review?.receiptId;
  const proof = { actor: run.state.owner, proofId };
  return (
    !!proofId &&
    !!reviewId &&
    (plan.status === "approved" || plan.status === "invalidated") &&
    plan.profile.target.repository === owner.repository &&
    plan.approval?.operator === run.state.owner &&
    planReviewMatches(tx, { ...run.state, history: [plan] }, reviewId) &&
    same(authority(tx, owner.runId, proofId), proof) &&
    same(tx.get<Approval>("plan-approval", [owner.runId, proofId]), {
      owner,
      authority: proof,
      reviewId,
    })
  );
}

function retainedExecution(tx: Reader, run: Run) {
  for (const plan of [...run.state.history].reverse()) {
    const scope = [run.state.runId, plan.ref];
    const head = tx.get<string>("execution-head", scope);
    const links =
      tx.get<Parameters<typeof validateDeliveryChain>[3]>("links", scope) ?? [];
    if (head === null && links.length === 0) continue;
    const chain = validateDeliveryChain(
      plan,
      run.state.runId,
      plan.ref,
      links,
      { integration: (id) => tx.get("integration", [id]) },
    );
    if (
      !chain ||
      links.length === 0 ||
      chain.head !== head ||
      !approvedOwnership(tx, run, plan)
    )
      throw gitState(
        "The retained execution head lacks an exact approved integration chain.",
      );
    return { head, plan };
  }
  return null;
}

function taskBaseline(tx: Reader, run: Run, branch?: string) {
  const retained = retainedExecution(tx, run);
  const taskBranch =
    branch ??
    retained?.plan.profile.target.branch ??
    run.state.history.at(-1)?.profile.target.branch;
  if (retained && taskBranch !== retained.plan.profile.target.branch)
    throw gitState(
      "The requested task ref differs from the retained integration chain.",
    );
  if (taskBranch === undefined) return { kind: "unused" as const, taskBranch };
  const ref = `refs/heads/${taskBranch}`;
  const registration = integrationRegistration(tx, run.state.repository, ref);
  if (registration.kind === "unused" && !retained)
    return { kind: "unused" as const, taskBranch };
  if (
    registration.kind !== "linked" ||
    registration.worktree.runId !== run.state.runId
  )
    throw gitState(
      "The task checkout has missing or conflicting registered ownership.",
    );
  const checkout = registration.worktree;
  const ownerPlan = run.state.history.find(
    (plan) => plan.ref === checkout.planRef,
  );
  if (
    !ownerPlan ||
    ownerPlan.profile.target.branch !== taskBranch ||
    ownerPlan.head !== checkout.head ||
    !approvedOwnership(tx, run, ownerPlan)
  )
    throw gitState(
      "The registered task checkout lacks exact approved plan ownership.",
    );
  if (!retained)
    return {
      kind: "initialized" as const,
      taskBranch,
      checkout,
      head: checkout.head,
    };
  // The certified commit chain remains with its original plan. Linked checkout
  // custody may have been renewed to a later approved plan at that exact head.
  if (
    ownerPlan.revision < retained.plan.revision ||
    (ownerPlan.ref !== retained.plan.ref && checkout.head !== retained.head)
  )
    throw gitState(
      "The registered checkout owner does not continue the retained integration baseline.",
    );
  return {
    kind: "retained" as const,
    taskBranch,
    checkout,
    head: retained.head,
  };
}

export function observePlanBaseline(
  store: Storage,
  run: Run,
  branch?: string,
  mainTip?: string,
  expectedHead: string | null = run.state.head,
) {
  const baseline = store.read((tx) => taskBaseline(tx, run, branch));
  const observed = observeRepository(run.state.repository, baseline.taskBranch);
  if (mainTip !== undefined && observed.mainTip !== mainTip)
    throw gitState("The observed main tip differs from the proposed plan pin.");
  if (baseline.kind === "unused") {
    if (
      observed.head !== (expectedHead ?? run.state.head) ||
      observed.taskHead !== null
    )
      throw gitState(
        "Git HEAD or the unused task ref differs from the planning baseline.",
      );
  } else if (
    (expectedHead !== null && expectedHead !== baseline.head) ||
    observed.taskHead !== baseline.head ||
    observeLinkedCommit(baseline.checkout).commit !== baseline.head
  ) {
    throw gitState(
      "The registered task ref or owned checkout differs from the approved execution baseline.",
    );
  }
  return observed;
}
