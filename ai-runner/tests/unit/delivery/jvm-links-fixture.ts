import {
  deliveryLink,
  commitProof,
  type IntegrationLookup,
  type JvmCardProof,
  type JvmCardProofQuery,
} from "../../../src/domain/delivery/links.js";
import { verifyJvmBuildContext } from "../../../src/domain/evidence.js";
import { reviewSubject } from "../../../src/domain/delivery/subject.js";
import {
  jvmCheck,
  jvmMachineReceipt,
} from "../../../src/domain/jvm-contracts.js";
import { approvedJvmPlan } from "../../fixtures/jvm-approval.js";
import {
  jvmCheckContextFixture,
  jvmCheckFixture,
  jvmReceiptFixture,
} from "../../fixtures/jvm-contracts.js";

export function jvmChainFixture() {
  const approval = approvedJvmPlan();
  const { state, planRef } = approval.command;
  const { runId } = state;
  const active = state.history.at(-1)!;
  const { head: parent } = active;
  const recipe = jvmCheckFixture();
  const { cardId, recipeId } = recipe;
  const { candidate: tree, source, attemptId } = jvmCheckContextFixture();
  const commit = "c".repeat(40);
  const review = {
    version: 1,
    id: "card-review",
    attemptId: "card-review-attempt",
    planRef,
    candidate: tree,
    reviewedRef: "refs/heads/candidate-card-1",
    scope: "card",
    worker: "card-implementer",
    reviewer: "card-reviewer",
    findings: [],
  };
  const workerAttemptId = "card-implementation-attempt";
  const workerGeneration = 2;
  const buildSubject = {
    runId,
    planRef,
    phase: "ordinary-card" as const,
    tree,
    head: parent,
    sourceId: "observed-candidate",
    generation: 4,
  };
  const build = { ...buildSubject, source };
  const jvmBuild = verifyJvmBuildContext(buildSubject, build);
  if (!jvmBuild) throw Error("No verified JVM build");
  const receipt = jvmMachineReceipt.parse({
    ...jvmReceiptFixture(recipe),
    runId,
    planRef,
    id: "card-check-receipt",
  });
  const checkReceipts = [receipt];
  const checkBindings = [{ recipeId, receiptId: receipt.id }];
  const link = deliveryLink.parse({
    id: "card-integration",
    runId,
    planRef,
    cardId,
    parent,
    commit,
    candidate: tree,
    checkBindings,
    checkReceipts,
    attempts: { [recipeId]: attemptId },
    review,
  });
  const proof = commitProof.parse({
    link,
    intent: {
      version: 1,
      runId,
      planRef,
      cardId,
      parent,
      tree,
      commit,
      checkReceipts: checkBindings,
      reviewReceiptId: review.id,
    },
    codeReview: {
      kind: "code-review",
      runId,
      cardId,
      head: parent,
      workerAttemptId,
      workerGeneration,
      review,
      checkReceipts,
      outcome: "passed",
    },
    contributors: [
      {
        runId,
        planRef,
        cardId,
        attemptId: workerAttemptId,
        actor: review.worker,
        role: "implementer",
      },
    ],
    correction: null,
    earlierCorrections: [],
    reservation: null,
    recheck: null,
  });
  const reviewedSubject = reviewSubject.parse({
    runId,
    planRef,
    phase: "reviewed",
    cardId,
    head: parent,
    candidate: tree,
    ref: review.reviewedRef,
    worker: review.worker,
    workerAttemptId,
    workerGeneration,
    correctionAttemptId: null,
    checkReceipts,
    reviewAttemptId: review.attemptId,
    reviewId: review.id,
    jvmBuild,
  });
  const observed = { commit, tree, parents: [parent], clean: true };
  const integrationRecord = { ...proof, observed };
  const integration = (id: string) =>
    id === link.id ? integrationRecord : null;
  const verified = {
    intent: structuredClone(proof.intent),
    reviewedSubject,
    checks: [{ attemptId, recipe: jvmCheck.parse(recipe), jvmBuild, receipt }],
  };
  const historicalFacts = {
    ...verified,
    git: { kind: "committed" as const, observed, build },
  } satisfies JvmCardProof;
  const pendingFacts = {
    ...verified,
    git: {
      kind: "candidate" as const,
      taskHead: parent,
      ref: review.reviewedRef,
      clean: true,
      build,
    },
  } satisfies JvmCardProof;
  const recoveredFacts = {
    ...historicalFacts,
    git: { ...historicalFacts.git, taskHead: commit },
  } satisfies JvmCardProof;
  const selects = (query: JvmCardProofQuery) =>
    query.runId === runId &&
    query.planRef === planRef &&
    query.cardId === cardId &&
    query.integrationId === link.id;
  const historical: IntegrationLookup = {
    integration,
    jvmCardProof: (query) =>
      selects(query) && query.kind === "historical" ? historicalFacts : null,
  };
  const pending: IntegrationLookup = {
    jvmCardProof: (query) =>
      selects(query) && query.kind === "prepare" ? pendingFacts : null,
  };
  const recovered: IntegrationLookup = {
    jvmCardProof: (query) =>
      selects(query) && query.kind === "recover" ? recoveredFacts : null,
  };
  return {
    ...approval,
    active,
    runId,
    planRef,
    link,
    proof,
    historical,
    historicalFacts,
    pending,
    pendingFacts,
    recovered,
    recoveredFacts,
    integrationRecord,
  };
}
