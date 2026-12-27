import { planCommand } from "../../../src/infrastructure/config/planning.js";
import { ownedRun } from "../../../src/infrastructure/config/store.js";
import { expect } from "vitest";
import { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { cliWorkspace } from "./workspace.js";
import { interruptedCommit } from "./interrupted-commit.js";

export function taskWorkspace() {
  const fixture = cliWorkspace();
  return { ...fixture, [Symbol.dispose]: fixture.dispose };
}

type Workspace = ReturnType<typeof taskWorkspace>;

export function saveTask(fixture: Workspace) {
  const { cli, repository } = fixture;
  expect(cli(["start", "task", "--repo", repository, "--authorize"]).code).toBe(
    0,
  );
  const draft = cli(["save-plan", "task", "--authorize"], fixture.draft());
  expect(draft.code, draft.stderr).toBe(0);
  return draft.data.planRef as string;
}

export function recordReview(
  {
    store,
    operator,
    runId = "task",
  }: Pick<Workspace, "store" | "operator"> & { runId?: string },
  ref: string,
  receipt: string,
  reviewer: string,
  whileClaimed?: () => void,
  expected: "recorded" | "conflict" = "recorded",
) {
  using db = openSqliteRunner(store);
  const supervisor = db.claimSupervisor(runId, null);
  expect(supervisor).not.toBeNull();
  expect(
    db.run(supervisor!).recordPlanReview({
      id: receipt,
      runId,
      planRef: ref,
      author: operator,
      reviewer,
      passed: true,
    }),
  ).toBe(expected);
  whileClaimed?.();
  using raw = openStorage(store);
  expect(
    raw.write((tx) => {
      tx.expect("supervisor", [runId], supervisor);
      tx.delete("supervisor", [runId]);
    }),
  ).toBe("recorded");
  return [
    "plan-review",
    runId,
    "--ref",
    ref,
    "--receipt",
    receipt,
    "--authorize",
  ];
}

export function approveTaskViaCli(fixture: Workspace) {
  const ref = saveTask(fixture);
  const review = recordReview(fixture, ref, "review-1", "independent-reviewer");
  expect(fixture.cli(review).code).toBe(0);
  expect(
    fixture.cli(["approve", "task", "--ref", ref, "--authorize"]).code,
  ).toBe(0);
  return ref;
}

// Repeated setup goes through the same plan commands as main, without starting
// a CLI process for each prerequisite. No plan, approval or authority is copied.
export async function approvedPrerequisite(
  fixture: ReturnType<typeof cliWorkspace>,
  {
    runId = "task",
    draft = fixture.draft(),
    receipt = "review-1",
    reviewer = "independent-reviewer",
  } = {},
) {
  const { repository, head, operator, store } = fixture;
  {
    using db = openSqliteRunner(store);
    expect(
      db.registerRun({
        runId,
        repository,
        head,
        owner: operator,
        revision: 0,
        history: [],
        questions: [],
      }),
    ).toBe("recorded");
  }
  using storage = openStorage(store, "existing");
  const plan = (
    operation: "save-plan" | "plan-review" | "approve",
    flags: Record<string, string>,
  ) =>
    planCommand(
      { operation, args: [runId], flags: { ...flags, authorize: true } },
      operation,
      storage,
      ownedRun(storage, runId, operator),
      operator,
      async () => JSON.parse(draft) as unknown,
    );
  const { data } = await plan("save-plan", {});
  if (!data.planRef) throw new Error("Missing prerequisite plan reference");
  const ref = data.planRef;
  recordReview({ store, operator, runId }, ref, receipt, reviewer);
  await plan("plan-review", { ref, receipt });
  await plan("approve", { ref });
  return ref;
}

// Only the prior commit observation is seeded. The CLI must recover it before replanning.
export async function replanRecoveredTask(fixture: Workspace) {
  const { cli } = fixture;
  const ref = await approvedPrerequisite(fixture);
  const pending = interruptedCommit(fixture, ref);
  expect(pending.prepare()).toBe("recorded");
  const reconcile = [
    "reconcile",
    "task",
    "--ref",
    ref,
    "--effect",
    pending.effectId,
  ];
  const inspection = cli([...reconcile, "--inspect"]);
  expect(inspection.code, inspection.stderr).toBe(0);
  const recovered = cli([
    ...reconcile,
    "--observation",
    inspection.data.observation,
    "--authorize",
  ]);
  expect(recovered.code, recovered.stderr).toBe(0);
  expect(recovered.data, recovered.stderr).toMatchObject({
    kind: "recorded",
    commit: pending.commit,
  });
  expect(
    cli([
      "replan",
      "task",
      "--ref",
      ref,
      "--reason",
      "Owner changed requirements",
      "--authorize",
    ]).code,
  ).toBe(0);
  const save = ["save-plan", "task", "--ref", ref, "--authorize"];

  return { ref, pending, save };
}

export function saveSuccessor(fixture: Workspace, save: string[]) {
  const change = fixture.cli(save, fixture.draft());
  expect(change.code, change.stderr).toBe(0);
  expect(change.stderr).toBe("");
  const successor = change.data.planRef as string;
  const review = recordReview(
    fixture,
    successor,
    "review-2",
    "another-reviewer",
  );
  return { successor, review };
}

export function approveSuccessor(
  fixture: Workspace,
  pending: ReturnType<typeof interruptedCommit>,
  successor: string,
  review: string[],
) {
  const { cli, git } = fixture;
  const snapshot = () => ({
    refs: git("for-each-ref", "--format=%(refname) %(objectname)"),
    worktrees: git("worktree", "list", "--porcelain"),
    index: git("-C", pending.path, "ls-files", "--stage"),
  });
  const before = snapshot();
  expect(cli(review).code).toBe(0);
  expect(cli(["approve", "task", "--ref", successor, "--authorize"]).code).toBe(
    0,
  );
  const execute = ["execute", "task", "--preview", "--ref", successor];
  const assign = ["assign", "task", "--preview", "--ref", successor];

  return {
    execute,
    assign,
    expectUnchanged(sessionsStarted: number) {
      expect(cli(["status", "task"]).data).toMatchObject({
        sessionsStarted,
        activeSupervisor: false,
      });

      expect(snapshot()).toEqual(before);
      expect(git("-C", pending.path, "rev-parse", "HEAD")).toBe(pending.commit);
      expect(git("rev-parse", "refs/heads/main")).toBe(fixture.head);
    },
  };
}
