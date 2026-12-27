import { expect, vi } from "vitest";
import {
  decideOrdinaryCardCommit,
  recordOrdinaryReview,
  reserveOrdinaryReview,
} from "../../../src/domain/coordination/ordinary-delivery.js";
import type { JvmCardProofQuery } from "../../../src/domain/delivery/links.js";
import { jvmOrdinaryReviewFixture } from "./jvm-ordinary-review-fixture.js";

const advisory = {
  id: "advisory-finding",
  duplicateKey: "maintainer-guidance",
  origin: "independent-reviewer",
  scope: "card",
  location: "build.gradle",
  severity: "minor",
  priority: "nice-to-have",
  rule: "Keep build tasks understandable",
  trigger: "A new lifecycle task is configured",
  impact: "The task purpose is unclear",
  evidence: "The task has no description",
  reproduction: "List Gradle tasks",
  resolution: "Describe the lifecycle task",
};

export async function jvmOrdinaryCommitFixture() {
  const {
    f,
    port,
    subject,
    reserveRequest,
    resultRequest,
    reviewFacts,
    current,
    settled,
  } = await jvmOrdinaryReviewFixture("card");
  expect(
    await reserveOrdinaryReview(reserveRequest(), f.digest, port),
  ).toMatchObject({ kind: "reserved" });
  expect(
    await recordOrdinaryReview(
      resultRequest([advisory]),
      f.digest,
      reviewFacts,
      port,
    ),
  ).toMatchObject({ kind: "passed" });
  const receipt = port.codeReview();
  const settlement = settled();
  if (!receipt || !settlement || !subject.origin)
    throw Error("No settled card review");
  const reservation = port.ordinaryReview(receipt.review.attemptId);
  if (!reservation) throw Error("No original card review reservation");
  const check = f.record()!;
  const build = check.attempt.jvmBuild!;
  const checked = reserveRequest();
  const card = f.profile.cards.find(({ id }) => id === subject.origin?.cardId)!;
  const {
    checkBindings,
    state,
    digest,
    planRef,
    operator,
    authority,
    expectedVersion,
    observedHead,
    links,
    workerEffects,
    checkReceipts,
    attempts,
  } = checked;
  const intent = {
    version: 1 as const,
    runId: f.owner.runId,
    planRef,
    cardId: card.id,
    parent: subject.head,
    tree: subject.tree,
    commit: "c".repeat(40),
    checkReceipts: checkBindings,
    reviewReceiptId: receipt.review.id,
  };
  const request = {
    state,
    digest,
    planRef,
    operator,
    authority,
    expectedVersion,
    observedHead,
    links,
    workerEffects,
    checkReceipts,
    attempts,
    intent,
    phase: "reviewed",
    integrationId: "candidate-integration",
    review: receipt.review,
    correction: null,
    eventId: "card-commit-reserved",
  };
  const worktree = {
    ...f.owner,
    id: "candidate-worktree",
    claimId: subject.origin.claimId,
    attemptId: subject.origin.attemptId,
    generation: subject.origin.generation,
    path: subject.origin.path,
    ref: `refs/heads/${subject.ref}`,
    head: subject.head,
    access: "write" as const,
  };
  const gitCommonDirectory = `${f.owner.repository}/.git`;
  const guard = {
    reservationId: "candidate-commit-effect",
    expectedVersion,
    taskRef: `refs/heads/${f.profile.target.branch}`,
    taskHead: subject.head,
    resultTree: subject.tree,
    allowedPaths: card.allowedFiles,
    worktree,
    gitCommonDirectory,
    effectSlot: null,
    observation: {
      kind: "linked" as const,
      worktree,
      canonicalPath: worktree.path,
      gitCommonDirectory,
      worker: "stopped" as const,
      dirtyPaths: ["src/feature.ts"],
      unsafePaths: [],
    },
  };
  const jvmCardProof = vi.fn((query: JvmCardProofQuery) =>
    query.kind === "prepare" &&
    query.runId === f.owner.runId &&
    query.planRef === planRef &&
    query.cardId === card.id &&
    query.integrationId === request.integrationId
      ? {
          intent,
          reviewedSubject: current(),
          checks: [
            {
              attemptId: check.attempt.id,
              recipe: check.attempt.recipe,
              jvmBuild: build,
              receipt: check.execution.receipt,
            },
          ],
          git: {
            kind: "candidate" as const,
            taskHead: subject.head,
            ref: subject.ref,
            clean: true,
            build,
          },
        }
      : null,
  );
  const source = { ...port, jvmCardProof };
  return {
    f,
    port: source,
    request,
    guard,
    reservation,
    settlement,
    receipt,
    decide: (lookup: Parameters<typeof decideOrdinaryCardCommit>[3] = source) =>
      decideOrdinaryCardCommit(request, guard, f.digest, lookup),
  };
}
