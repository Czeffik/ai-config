import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EffectReservation } from "../../../src/domain/coordination/effects.js";
import {
  worktreeCustodyKeys,
  type Worktree,
} from "../../../src/domain/coordination/identity.js";
import type { CommitProof } from "../../../src/domain/delivery/links.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { currentRun } from "../../../src/infrastructure/sqlite/ledger.js";
import type { cliWorkspace } from "./workspace.js";

/** Simulate interruption after the trusted runtime has durably observed one ref effect. */
export function interruptedCommit(
  fixture: ReturnType<typeof cliWorkspace>,
  planRef: string,
) {
  const { root, repository, head, git, store } = fixture;
  const path = join(root, "integration");
  const ref = "refs/heads/codex/cli-fixture";
  git("worktree", "add", "-b", "codex/cli-fixture", path, head);
  mkdirSync(join(path, "src"));
  writeFileSync(join(path, "src/feature.txt"), "Exact candidate\n");
  git("-C", path, "add", "src/feature.txt");
  git("-C", path, "commit", "-m", "Trusted candidate fixture");
  const commit = git("-C", path, "rev-parse", "HEAD");
  const tree = git("-C", path, "rev-parse", "HEAD^{tree}");
  const runId = "task";
  const owner = { repository, runId, planRef };
  const common = join(repository, ".git");
  const integration: Worktree = {
    ...owner,
    head,
    path,
    ref,
    id: "integration",
    claimId: "integration-claim",
    attemptId: "integration-attempt",
    generation: 1,
    access: "write",
  };
  const worker: Worktree = {
    ...integration,
    path: join(root, "worker"),
    ref: "refs/heads/codex/worker",
    id: "worker-view",
    claimId: "worker-claim",
    attemptId: "worker-attempt",
  };
  const effectId = "interrupted-commit";
  using db = openStorage(store);
  const run = db.read((tx) => currentRun(tx, runId))!;
  const profile = run.state.history.at(-1)!.profile;
  const recipe = profile.checks.find((check) => check.scope === "card")!;
  if (recipe.name !== "npm-test") throw new Error("Expected npm fixture");
  if (recipe.scope !== "card") throw new Error("Expected card recipe");
  const cardId = recipe.cardId;
  const check: CommitProof["link"]["checkReceipts"][number] = {
    version: 1,
    kind: "check",
    id: "checker-receipt",
    runId,
    planRef,
    recipeId: recipe.recipeId,
    attemptId: "check-attempt",
    candidate: tree,
    checkerDigest: profile.checker.digest,
    imageId: profile.checker.imageId,
    checkId: recipe.name,
    argv: [...recipe.argv],
    assertions: [...recipe.assertions],
    observedExitCode: 0,
    observedDigest: recipe.assertions[1].digest,
    passed: true,
    scope: "card",
    cardId,
  };
  const checkBindings = [{ recipeId: recipe.recipeId, receiptId: check.id }];
  const attempts = { [recipe.recipeId]: check.attemptId };
  const review = {
    version: 1 as const,
    id: "code-review",
    planRef,
    attemptId: "review-attempt",
    candidate: tree,
    reviewedRef: worker.ref,
    scope: "card" as const,
    worker: "implementer",
    reviewer: "independent-code-reviewer",
    findings: [],
  };
  const codeReview = {
    kind: "code-review" as const,
    runId,
    cardId,
    head,
    workerAttemptId: worker.attemptId,
    workerGeneration: worker.generation,
    review,
    checkReceipts: [check],
    outcome: "passed" as const,
  };
  const intent = {
    version: 1 as const,
    runId,
    planRef,
    cardId,
    parent: head,
    commit,
    tree,
    checkReceipts: checkBindings,
    reviewReceiptId: review.id,
  };
  const proof: CommitProof = {
    intent,
    codeReview,
    correction: null,
    earlierCorrections: [],
    reservation: null,
    recheck: null,
    link: {
      id: "integration-receipt",
      runId,
      planRef,
      cardId,
      parent: head,
      commit,
      candidate: tree,
      checkBindings,
      checkReceipts: [check],
      attempts,
      review,
    },
    contributors: [
      {
        runId,
        planRef,
        cardId,
        attemptId: worker.attemptId,
        actor: review.worker,
        role: "implementer",
      },
    ],
  };
  const update = { ref, commit, tree, parents: [head] as const, mainTip: null };
  const reservation: EffectReservation = {
    id: effectId,
    expectedVersion: run.version,
    owner,
    target: {
      kind: "commit",
      update,
      ordinaryChecks: {
        gate: {
          subject: {
            owner,
            phase: "ordinary-card",
            sourceId: "candidate",
            generation: 1,
            head,
            tree,
            ref: worker.ref,
            clean: false,
            origin: {
              cardId,
              attemptId: worker.attemptId,
              claimId: worker.claimId,
              generation: worker.generation,
              path: worker.path,
              worker: review.worker,
            },
          },
          pending: [],
          current: [],
          failures: [],
          retry: null,
        },
        target: null,
      },
    },
  };
  const observation = {
    id: "observed-commit-effect",
    reservationId: effectId,
    owner,
    target: reservation.target,
    status: "observed",
    result: { kind: "ref-updated", update, clean: true },
  };
  // The trusted cause records checker and review receipts before Git. The test focuses on the later CLI recovery boundary.
  // Own the SQLite connection only while seeding, leaving CLI processes free to use independent connections.
  return {
    effectId,
    path,
    commit,
    tree,
    prepare: () => {
      using seed = openStorage(store);
      return seed.write((tx) => {
        tx.insert("commit-intent", [runId, planRef, cardId], {
          reservation,
          update,
          delivery: { intent, proof },
          guard: { gitCommonDirectory: common, worktree: worker },
        });
        tx.insert("effect", [effectId], { reservation, state: "observed" });
        tx.insert("effect-start", [effectId], run.version + 2);
        tx.insert("effect-observation", [observation.id], observation);
        tx.insert("effect-current-observation", [effectId], observation);
        tx.insert("code-review", [review.id], codeReview);
        tx.insert("check-receipt", [check.id], check);
        tx.insert("worktree", [integration.id], integration);
        for (const key of worktreeCustodyKeys(integration, common))
          tx.insert("worktree-custody", key, {
            state: "linked",
            worktree: integration,
            gitCommonDirectory: common,
          });
        tx.put("run", [runId], {
          ...run,
          version: run.version + 3,
          phase: "reviewed",
          sessionsStarted: 2,
        });
      });
    },
  };
}
