import { join } from "node:path";
import { expect } from "vitest";
import {
  worktreeCustodyKeys,
  type Worktree,
  type WorktreeCustodian,
} from "../../../src/domain/coordination/identity.js";
import type { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import type { taskWorkspace } from "./task.js";

export function initialCheckout(
  fixture: ReturnType<typeof taskWorkspace>,
  raw: ReturnType<typeof openStorage>,
  planRef: string,
) {
  const { git, head, repository, root } = fixture;
  const scope = ["task", planRef];
  const questionKey = [...scope, "question", 1];
  expect(
    raw.write((tx) => {
      tx.insert("execution-question", questionKey, {
        id: "question",
        generation: 1,
        affectedCards: ["card-1"],
        text: "Which case applies?",
        askedAt: new Date().toISOString(),
        answer: null,
      });
      tx.insert("question-generation", [...scope, "question"], 1);
      tx.insert("schedule", scope, {
        phase: "implementing",
        corrections: [],
        blockedCards: ["card-1"],
        workerEffects: [],
        checkedCardId: null,
      });
    }),
  ).toBe("recorded");

  const branch = "codex/cli-fixture";
  const worktree: Worktree = {
    id: "integration",
    runId: "task",
    planRef,
    repository,
    head,
    path: join(root, "integration"),
    ref: `refs/heads/${branch}`,
    claimId: "integration-claim",
    attemptId: "integration-attempt",
    generation: 1,
    access: "write",
  };
  const common = join(repository, ".git");
  const keys = worktreeCustodyKeys(worktree, common);
  const custody: WorktreeCustodian = {
    state: "linked",
    worktree,
    gitCommonDirectory: common,
  };
  return {
    git,
    raw,
    scope,
    questionKey,
    worktree,
    keys,
    custody,
    preview: ["execute", "task", "--preview", "--ref", planRef],
    assign: ["assign", "task", "--preview", "--ref", planRef],
    answer: (generation: number, decision: string) => [
      "resolve-question",
      "task",
      "question",
      "--ref",
      planRef,
      "--kind",
      "clarification",
      "--authorize",
      "--generation",
      String(generation),
      "--answer",
      decision,
    ],
    createWorktree() {
      git("worktree", "add", "-b", branch, worktree.path, head);
    },
    recordCustody() {
      expect(
        raw.write((tx) => {
          tx.insert("worktree", [worktree.id], worktree);
          for (const key of keys) tx.insert("worktree-custody", key, custody);
        }),
      ).toBe("recorded");
    },
  };
}
