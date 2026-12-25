import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, it } from "vitest";
import {
  worktreeCustodyKeys,
  type Worktree,
  type WorktreeCustodian,
} from "../../../src/domain/coordination/identity.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import { buildCli, cliWorkspace } from "../../fixtures/cli/workspace.js";

beforeAll(buildCli, 25_000);

it(
  "preview, assignment and generation-bound answers use the exact owned checkout before the first commit",
  { timeout: 60_000 },
  () => {
    const fixture = cliWorkspace();
    try {
      const { cli, git, head, root, repository, store, operator } = fixture;
      expect(
        cli(["start", "task", "--repo", repository, "--authorize"]).code,
      ).toBe(0);
      const planRef = cli(["save-plan", "task", "--authorize"], fixture.draft())
        .data.planRef as string;
      {
        using db = openSqliteRunner(store);
        const supervisor = db.claimSupervisor("task", null)!;
        expect(
          db.run(supervisor).recordPlanReview({
            id: "review",
            runId: "task",
            planRef,
            author: operator,
            reviewer: "independent",
            passed: true,
          }),
        ).toBe("recorded");
        using raw = openStorage(store);
        expect(
          raw.write((tx) => {
            tx.expect("supervisor", ["task"], supervisor);
            tx.delete("supervisor", ["task"]);
          }),
        ).toBe("recorded");
      }
      expect(
        cli([
          "plan-review",
          "task",
          "--ref",
          planRef,
          "--receipt",
          "review",
          "--authorize",
        ]).code,
      ).toBe(0);
      expect(
        cli(["approve", "task", "--ref", planRef, "--authorize"]).code,
      ).toBe(0);
      const scope = ["task", planRef];
      const questionKey = [...scope, "question", 1];
      using raw = openStorage(store);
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
      const preview = ["execute", "task", "--preview", "--ref", planRef];
      const assign = ["assign", "task", "--preview", "--ref", planRef];
      const answer = [
        "resolve-question",
        "task",
        "question",
        "--ref",
        planRef,
        "--kind",
        "clarification",
        "--authorize",
      ];
      const decision = [
        ...answer,
        "--generation",
        "1",
        "--answer",
        "Use the approved case",
      ];
      const worktree: Worktree = {
        id: "integration",
        runId: "task",
        planRef,
        repository,
        head,
        path: join(root, "integration"),
        ref: "refs/heads/codex/cli-fixture",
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
      const denyGit = () => {
        for (const command of [preview, assign, decision])
          expect(cli(command).stderr, command[0]).toContain("[git-state]");
        expect(
          raw.read((tx) => tx.get("execution-question", questionKey)),
        ).toMatchObject({ answer: null });
      };
      expect(cli(preview).data).toMatchObject({
        head,
        cardId: null,
        selection: { kind: "waiting" },
      });
      git("worktree", "add", "-b", "codex/cli-fixture", worktree.path, head);
      denyGit();
      expect(
        raw.write((tx) => {
          tx.insert("worktree", [worktree.id], worktree);
          for (const key of keys) tx.insert("worktree-custody", key, custody);
        }),
      ).toBe("recorded");
      const admitted = cli(preview);
      expect(admitted.stderr).toBe("");
      expect(admitted.data).toMatchObject({
        kind: "preview",
        planRef,
        head,
        cardId: null,
        selection: { kind: "waiting" },
      });
      expect(cli(assign).stderr).toContain("[conflict]");
      expect(
        cli([
          ...answer,
          "--generation",
          "2",
          "--answer",
          "Use the approved case",
        ]).stderr,
      ).toContain("[not-found]");
      const duplicate = { ...worktree, id: "competing-view", generation: 2 };
      expect(
        raw.write((tx) => tx.insert("worktree", [duplicate.id], duplicate)),
      ).toBe("recorded");
      denyGit();
      expect(raw.write((tx) => tx.delete("worktree", [duplicate.id]))).toBe(
        "recorded",
      );
      expect(
        raw.write((tx) =>
          tx.put("worktree-custody", keys[0], {
            ...custody,
            worktree: duplicate,
          }),
        ),
      ).toBe("recorded");
      denyGit();
      expect(
        raw.write((tx) => tx.put("worktree-custody", keys[0], custody)),
      ).toBe("recorded");
      git(
        "-C",
        worktree.path,
        "commit",
        "--allow-empty",
        "-m",
        "Move task checkout",
      );
      denyGit();
      git("-C", worktree.path, "reset", "--hard", head);
      git("commit", "--allow-empty", "-m", "Move primary pin");
      denyGit();
      git("reset", "--hard", head);
      const unrelated = join(worktree.path, "unrelated.txt");
      writeFileSync(unrelated, "Unrelated task checkout edit\n");
      denyGit();
      unlinkSync(unrelated);
      const refs = git("for-each-ref", "--format=%(refname) %(objectname)");
      const index = git("-C", worktree.path, "ls-files", "--stage");
      const accepted = cli(decision);
      expect(accepted.stderr).toBe("");
      expect(accepted.data).toMatchObject({ kind: "answered", generation: 1 });
      expect(
        cli([
          ...answer,
          "--generation",
          "1",
          "--answer",
          "A contradictory answer",
        ]).stderr,
      ).toContain("[conflict]");
      expect(cli(assign).data).toMatchObject({
        kind: "preview",
        planRef,
        head,
        cardId: "card-1",
        sessionsStarted: 0,
      });
      expect(raw.read((tx) => tx.get("execution-head", scope))).toBeNull();
      expect(
        raw.read((tx) => tx.get("execution-question", questionKey)),
      ).toMatchObject({ answer: { text: "Use the approved case" } });
      expect(git("for-each-ref", "--format=%(refname) %(objectname)")).toBe(
        refs,
      );
      expect(git("-C", worktree.path, "ls-files", "--stage")).toBe(index);
    } finally {
      fixture.dispose();
    }
  },
);
