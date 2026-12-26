import { expect } from "vitest";
import { openSqliteRunner } from "../../../src/infrastructure/sqlite/index.js";
import { openStorage } from "../../../src/infrastructure/sqlite/storage.js";
import { cliWorkspace } from "../cli/workspace.js";

export function approve(
  workspace: Omit<ReturnType<typeof cliWorkspace>, "draft">,
  id: string,
  draft: string,
) {
  const { cli, repository, operator, store } = workspace;
  expect(cli(["start", id, "--repo", repository, "--authorize"]).stderr).toBe(
    "",
  );
  const saved = cli(["save-plan", id, "--authorize"], draft);
  expect(saved.stderr).toBe("");
  const ref = saved.data.planRef as string;
  {
    using db = openSqliteRunner(store);
    const supervisor = db.claimSupervisor(id, null)!;
    const review = {
      id: `review-${id}`,
      runId: id,
      planRef: ref,
      author: operator,
      reviewer: "fixture-independent-plan-reviewer",
      passed: true,
    };
    expect(db.run(supervisor).recordPlanReview(review)).toBe("recorded");
    using raw = openStorage(store);
    expect(
      raw.write((tx) => {
        tx.expect("supervisor", [id], supervisor);
        tx.delete("supervisor", [id]);
      }),
    ).toBe("recorded");
  }
  expect(
    cli([
      "plan-review",
      id,
      "--ref",
      ref,
      "--receipt",
      `review-${id}`,
      "--authorize",
    ]).stderr,
  ).toBe("");
  expect(cli(["approve", id, "--ref", ref, "--authorize"]).stderr).toBe("");
  return ref;
}
